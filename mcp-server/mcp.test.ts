import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { AgentSessionManager, executeAgentTool } from '../src/libs/agent/index';
import * as dwgCodec from '../src/libs/dwg/index';
import { createMechanicalFlangeSample } from '../src/libs/core/index';
import { serializeProject } from '../src/libs/export/index';
import { runCli } from '../cli/free2dcad-cli';
import { createWorkspaceHostIO, findLocalChromiumBinary, resolveSandboxedPath } from './workspaceFs';
import { startLiveBridgeServer } from './liveBridgeServer';
import { createMcpDispatcher } from './protocol';

const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * Removes a temp folder. On Windows a helper process of the PNG preview browser can still hold its own temp file
 * for a moment after the CLI has returned, so a delete may hit EBUSY or EPERM (ENOTEMPTY for the folder). Only those
 * are retried, with a growing pause and at most 30 s in all (at 100 % CPU the browser's renderer and crash handler
 * outlived the CLI by more than 10 s, 24/12); any other error, or a lock that outlasts every retry, is thrown, so a
 * real leak or lock still fails the test. (fs.rm's own maxRetries restarts its count in each folder level and waited
 * more than 90 s for a held file, longer than the test.)
 */
async function removeTempDir(dir: string): Promise<void> {
  const busy = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);
  for (let attempt = 1; ; attempt++) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (attempt >= 16 || !busy.has((err as NodeJS.ErrnoException).code ?? '')) throw err;
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
}

function sendRawHttp(port: number, rawRequest: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      sock.write(rawRequest);
    });
    let out = '';
    // Every caller sends `Connection: close`, so the answer is complete when the server closes the socket. No idle
    // limit: a busy PC can take more than a few seconds to answer, and a cut-off answer would fail the test.
    sock.on('data', (d) => {
      out += d.toString('utf8');
    });
    sock.on('end', () => resolve(out));
    sock.on('close', () => resolve(out));
    sock.on('error', reject);
  });
}

describe('MCP Workspace Sandbox, Authenticated HTTP MCP, Live Bridge, Stdio, CLI & IP Hygiene', () => {
  it('enforces workspace path sandbox: allows ..draft.f2d, blocks traversal, device names, .git, and bad export extensions', async () => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'f2d-sandbox-'));
    try {
      const safe = resolveSandboxedPath(tmpRoot, 'sub/plan.f2d');
      expect(safe.startsWith(fs.realpathSync(tmpRoot))).toBe(true);

      // Ordinary in-root filename starting with `..` MUST be allowed!
      const dotDotFile = resolveSandboxedPath(tmpRoot, '..draft.f2d');
      expect(dotDotFile.endsWith('..draft.f2d')).toBe(true);

      expect(() => resolveSandboxedPath(tmpRoot, '../outside.f2d')).toThrow(/Access denied/i);
      expect(() => resolveSandboxedPath(tmpRoot, path.resolve(tmpRoot, '..', 'escape.dxf'))).toThrow(/Access denied/i);
      expect(() => resolveSandboxedPath(tmpRoot, 'bad\0name.f2d')).toThrow(/null byte/i);
      expect(() => resolveSandboxedPath(tmpRoot, 'CON', { forWrite: true })).toThrow(/reserved/i);
      expect(() => resolveSandboxedPath(tmpRoot, 'NUL.dxf', { forWrite: true })).toThrow(/reserved/i);
      expect(() => resolveSandboxedPath(tmpRoot, 'CONIN$.svg', { forWrite: true })).toThrow(/reserved/i);
      expect(() => resolveSandboxedPath(tmpRoot, 'CONOUT$.svg', { forWrite: true })).toThrow(/reserved/i);
      expect(() => resolveSandboxedPath(tmpRoot, 'COM0.svg', { forWrite: true })).toThrow(/reserved/i);
      expect(() => resolveSandboxedPath(tmpRoot, 'LPT0.svg', { forWrite: true })).toThrow(/reserved/i);
      expect(() => resolveSandboxedPath(tmpRoot, 'COM\u00b9.svg', { forWrite: true })).toThrow(/reserved/i);
      expect(() => resolveSandboxedPath(tmpRoot, 'con .svg', { forWrite: true })).toThrow(/reserved/i);
      expect(() => resolveSandboxedPath(tmpRoot, '.git/hooks/pre-commit', { forWrite: true })).toThrow(/\.git/i);
      // NTFS bypass regressions: ADS `:`, 8.3 shortname `GIT~1`, trailing dot/space `.git.` / `.git `
      expect(() => resolveSandboxedPath(tmpRoot, 'evil.cmd:x.svg', { forWrite: true })).toThrow(/stream|:/i);
      expect(() => resolveSandboxedPath(tmpRoot, '.git::$INDEX_ALLOCATION/ads.svg', { forWrite: true })).toThrow(/stream|:/i);
      expect(() => resolveSandboxedPath(tmpRoot, 'GIT~1/short83.svg', { forWrite: true })).toThrow(/8\.3|short/i);
      expect(() => resolveSandboxedPath(tmpRoot, '.git./x.svg', { forWrite: true })).toThrow(/trailing|\.git/i);
      expect(() => resolveSandboxedPath(tmpRoot, '.git /x.svg', { forWrite: true })).toThrow(/trailing|\.git/i);

      // Chained dangling junction escape + in-root junction into `.git` (Windows zero-admin regression!)
      if (process.platform === 'win32') {
        const outsideDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'f2d-outside-'));
        try {
          await fsp.mkdir(path.join(tmpRoot, '.git'), { recursive: true });
          const juncOut = path.join(tmpRoot, 'junc-out');
          const juncDeep = path.join(tmpRoot, 'junc-deep');
          const juncGit = path.join(tmpRoot, 'junc-git');
          await fsp.symlink(outsideDir, juncOut, 'junction');
          await fsp.symlink(path.join(juncOut, 'newsub'), juncDeep, 'junction');
          await fsp.symlink(path.join(tmpRoot, '.git'), juncGit, 'junction');

          expect(() => resolveSandboxedPath(tmpRoot, 'junc-deep/pwn.f2d', { forWrite: true })).toThrow(/Access denied/i);
          expect(() => resolveSandboxedPath(tmpRoot, 'junc-git/pwn.svg', { forWrite: true })).toThrow(/\.git/i);
        } finally {
          await fsp.rm(outsideDir, { recursive: true, force: true });
        }
      }

      const rwIO = createWorkspaceHostIO({ workspaceRoot: tmpRoot, allowWrite: true });
      const mgr = new AgentSessionManager();
      const badExt = await executeAgentTool(
        mgr,
        'cad_save_or_export',
        { format: 'dxf', path: 'run-me.cmd' },
        rwIO,
      );
      expect(badExt.ok).toBe(false);
      expect(badExt.error).toMatch(/extension/i);

      const roIO = createWorkspaceHostIO({ workspaceRoot: tmpRoot, allowWrite: false });
      await expect(roIO.writeTextFile!('blocked.f2d', '{}')).rejects.toThrow(/read-only/i);

      // Multi-linked hardlink target MUST NOT be overwritten!
      const hlSource = path.join(tmpRoot, 'orig.svg');
      const hlLink = path.join(tmpRoot, 'hardlinked.svg');
      await fsp.writeFile(hlSource, '<svg/>', 'utf8');
      await fsp.link(hlSource, hlLink);
      await expect(rwIO.writeTextFile!('hardlinked.svg', '<svg>pwn</svg>')).rejects.toThrow(/hardlink/i);
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('secures Live Co-pilot Bridge (Tauri CORS, session-scoped SSE, Host check, and malformed `GET //` survival)', async () => {
    const mgr = new AgentSessionManager();
    const bridge = await startLiveBridgeServer({ port: 0, sessionMgr: mgr });
    try {
      const health = await fetch(`${bridge.url}/health`);
      expect(health.status).toBe(200);

      // Malformed `GET // HTTP/1.1` MUST return 400 and NEVER crash the server!
      const badRaw = await sendRawHttp(bridge.port, 'GET // HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
      expect(badRaw).toContain('400');

      // Server is still alive after malformed request
      const health2 = await fetch(`${bridge.url}/health`);
      expect(health2.status).toBe(200);

      // Windows Tauri v2 origin `http://tauri.localhost` MUST receive CORS header; hostile origin MUST get 403!
      const tauriRes = await fetch(`${bridge.url}/health`, { headers: { Origin: 'http://tauri.localhost' } });
      expect(tauriRes.status).toBe(200);
      expect(tauriRes.headers.get('access-control-allow-origin')).toBe('http://tauri.localhost');

      const evilRes = await fetch(`${bridge.url}/health`, { headers: { Origin: 'https://evil.example' } });
      expect(evilRes.status).toBe(403);

      // Auth checks
      expect((await fetch(`${bridge.url}/document`)).status).toBe(401);
      expect((await fetch(`${bridge.url}/document`, { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);

      const authDoc = await fetch(`${bridge.url}/document`, {
        headers: { Authorization: `Bearer ${bridge.token}` },
      });
      expect(authDoc.status).toBe(200);
      expect(bridge.token.length).toBe(64); // 256-bit random token
      expect(((await authDoc.json()) as { projectJson: string }).projectJson).toContain('"format":"Free2dCad"');

      // Unknown named session MUST return 404 without creating or evicting sessions!
      const beforeIds = mgr.listSessionIds();
      const ghostDoc = await fetch(`${bridge.url}/document?sessionId=ghost_read_probe`, {
        headers: { Authorization: `Bearer ${bridge.token}` },
      });
      expect(ghostDoc.status).toBe(404);
      expect(mgr.listSessionIds()).toEqual(beforeIds);

      // Oversized /ui-context body MUST return clean HTTP 413 with Connection: close and NOT poison follow-up requests!
      const tooBig = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bridge.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ documentName: 'x'.repeat(300 * 1024), selectedIds: [] }),
      });
      expect(tooBig.status).toBe(413);
      expect((tooBig.headers.get('connection') || '').toLowerCase()).toBe('close');
      const after413 = await fetch(`${bridge.url}/health`);
      expect(after413.status).toBe(200);

      // Optimistic concurrency: sync with expectedServerVersion, bump via MCP broadcast, verify late auto-sync returns 409!
      const initSync = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bridge.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: 'default',
          uiRevision: 7,
          force: true,
          projectJson: JSON.stringify({
            format: 'Free2dCad',
            version: '1.0',
            document: mgr.getDocument(),
          }),
          uiContext: {
            connected: true,
            selectedIds: [],
            mutationBlockReason: 'Paper Space is active.',
          },
        }),
      });
      expect(initSync.status).toBe(200);
      const initSyncBody = (await initSync.json()) as { serverEpoch: string; serverVersion: number };
      expect(initSyncBody.serverEpoch).toBe(bridge.serverEpoch);
      expect(initSyncBody.serverVersion).toBeGreaterThanOrEqual(1);
      expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space is active.');
      // Clear default client's own block so subsequent per-client block ownership tests start clean!
      const clearInitBlock = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mutationBlockReason: null }),
      });
      expect(clearInitBlock.status).toBe(200);
      expect(bridge.getUiContext().mutationBlockReason).toBeNull();

      // Non-monotonic uiRevision MUST be rejected with 409!
      const nonMono = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bridge.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: 'default',
          uiRevision: 3,
          expectedServerEpoch: initSyncBody.serverEpoch,
          expectedServerVersion: initSyncBody.serverVersion,
        }),
      });
      expect(nonMono.status).toBe(409);

      // Simulate MCP mutation bumping serverVersion; stale in-flight auto-sync MUST get 409 and NOT overwrite MCP doc!
      await executeAgentTool(mgr, 'cad_add_entities', {
        entities: [{ type: 'circle', center: { x: 25, y: 25 }, radius: 5 }],
      });
      bridge.broadcastDocumentUpdate('default', mgr.getDocument(), 'MCP added circle');
      const lateAutoSync = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bridge.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: 'default',
          uiRevision: 8,
          expectedServerEpoch: initSyncBody.serverEpoch,
          expectedServerVersion: initSyncBody.serverVersion,
          projectJson: JSON.stringify({
            format: 'Free2dCad',
            version: '1.0',
            document: { ...mgr.getDocument(), entities: [] },
          }),
        }),
      });
      expect(lateAutoSync.status).toBe(409);
      expect(mgr.getDocument().entities).toHaveLength(1);

      // /ui-context with syncCurrentLayer updates default session ONLY when expectedServerVersion matches!
      await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'add_layer', layerName: 'A-FURN' });
      const curDocMeta = (await (
        await fetch(`${bridge.url}/document`, { headers: { Authorization: `Bearer ${bridge.token}` } })
      ).json()) as { serverEpoch: string; serverVersion: number };
      const staleCtxSync = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bridge.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          connected: true,
          selectedIds: [],
          currentLayer: 'A-FURN',
          syncCurrentLayer: true,
          expectedServerEpoch: curDocMeta.serverEpoch,
          expectedServerVersion: curDocMeta.serverVersion - 1,
        }),
      });
      expect(staleCtxSync.status).toBe(200);
      expect(((await staleCtxSync.json()) as { layerSynced: boolean }).layerSynced).toBe(false);
      expect(mgr.getDocument().currentLayer).not.toBe('A-FURN');

      const ctxSync = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bridge.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          connected: true,
          selectedIds: [],
          currentLayer: 'A-FURN',
          syncCurrentLayer: true,
          expectedServerEpoch: curDocMeta.serverEpoch,
          expectedServerVersion: curDocMeta.serverVersion,
        }),
      });
      expect(ctxSync.status).toBe(200);
      expect(((await ctxSync.json()) as { layerSynced: boolean }).layerSynced).toBe(true);
      expect(mgr.getDocument().currentLayer).toBe('A-FURN');

      // /ui-context with syncCurrentLayer:true and omitted expectedServerVersion MUST NOT revert MCP layer!
      await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'add_layer', layerName: 'A-DOOR' });
      await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'set_current_layer', layerName: 'A-DOOR' });
      bridge.broadcastDocumentUpdate('default', mgr.getDocument(), 'MCP set A-DOOR');
      const noVerCtxSync = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connected: true,
          selectedIds: [],
          currentLayer: 'A-FURN',
          syncCurrentLayer: true,
        }),
      });
      expect(noVerCtxSync.status).toBe(200);
      expect(((await noVerCtxSync.json()) as { layerSynced: boolean }).layerSynced).toBe(false);
      expect(mgr.getDocument().currentLayer).toBe('A-DOOR');

      // Reordered /ui-context from the same clientSessionId (seq 2 arrives before delayed seq 1) MUST NOT regress layer!
      const latestDocMeta = (await (
        await fetch(`${bridge.url}/document`, { headers: { Authorization: `Bearer ${bridge.token}` } })
      ).json()) as { serverEpoch: string; serverVersion: number };
      const newerLayerReq = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connected: true,
          selectedIds: [],
          currentLayer: 'A-FURN',
          syncCurrentLayer: true,
          clientSessionId: 'ui_order_test',
          contextSeq: 2,
          expectedServerEpoch: latestDocMeta.serverEpoch,
          expectedServerVersion: latestDocMeta.serverVersion,
        }),
      });
      expect(newerLayerReq.status).toBe(200);
      expect(((await newerLayerReq.json()) as { layerSynced: boolean }).layerSynced).toBe(true);
      expect(mgr.getDocument().currentLayer).toBe('A-FURN');

      const delayedEarlierLayerReq = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connected: true,
          selectedIds: [],
          currentLayer: 'A-DOOR',
          syncCurrentLayer: true,
          clientSessionId: 'ui_order_test',
          contextSeq: 1,
          expectedServerEpoch: latestDocMeta.serverEpoch,
          expectedServerVersion: latestDocMeta.serverVersion,
        }),
      });
      expect(delayedEarlierLayerReq.status).toBe(200);
      expect(((await delayedEarlierLayerReq.json()) as { layerSynced: boolean }).layerSynced).toBe(false);
      expect(mgr.getDocument().currentLayer).toBe('A-FURN');

      // Strict JSON object / projectJson / 65-char session alias validation on /sync-from-ui & /ui-context
      const nullBodySync = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: 'null',
      });
      expect(nullBodySync.status).toBe(400);
      expect(((await nullBodySync.json()) as { error: string }).error).toContain('JSON object');

      const nullBodyCtx = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: 'null',
      });
      expect(nullBodyCtx.status).toBe(400);
      expect(((await nullBodyCtx.json()) as { error: string }).error).toContain('JSON object');

      const badProjJson = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'default', projectJson: 12345 }),
      });
      expect(badProjJson.status).toBe(400);

      // /ui-context accepts contextSeq: 0 on a fresh clientSessionId (prevSeq defaults to -1)
      const seqZeroReq = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connected: true,
          selectedIds: [],
          currentLayer: 'A-FURN',
          syncCurrentLayer: true,
          clientSessionId: 'ui_zero_seq_test',
          contextSeq: 0,
          expectedServerEpoch: latestDocMeta.serverEpoch,
          expectedServerVersion: latestDocMeta.serverVersion,
        }),
      });
      expect(seqZeroReq.status).toBe(200);
      expect(((await seqZeroReq.json()) as { layerSynced: boolean }).layerSynced).toBe(true);

      // Reconnect / second-tab Pull flow: a NEW clientSessionId with low uiRevision (e.g. 1 < 7) succeeds when expectedServerVersion matches!
      const freshTabSync = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_reloaded_tab',
          uiRevision: 1,
          expectedServerEpoch: latestDocMeta.serverEpoch,
          expectedServerVersion: latestDocMeta.serverVersion,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(freshTabSync.status).toBe(200);
      // Restore session uiRevision to 7 for downstream SSE check below
      const restoreRevBody = (await freshTabSync.json()) as { serverEpoch: string; serverVersion: number };
      const restoreSync = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_reloaded_tab',
          uiRevision: 7,
          expectedServerEpoch: restoreRevBody.serverEpoch,
          expectedServerVersion: restoreRevBody.serverVersion,
        }),
      });
      expect(restoreSync.status).toBe(200);

      // 65-char session alias & trailing-space-at-boundary idempotency MUST canonicalize identically!
      const long64 = 's'.repeat(64);
      const long65 = `${long64}X`;
      await executeAgentTool(mgr, 'cad_new_drawing', { sessionId: long64, name: 'Long64', units: 'mm' });
      bridge.broadcastDocumentUpdate(long64, mgr.getDocument(long64), 'Long64 v1');
      const aliasSync = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: long65,
          expectedServerVersion: 0,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument(long64) }),
        }),
      });
      expect(aliasSync.status).toBe(409);

      const spaceBoundaryId = `${'b'.repeat(63)} c`;
      await executeAgentTool(mgr, 'cad_new_drawing', { sessionId: spaceBoundaryId, name: 'SpaceBoundary', units: 'mm' });
      const spaceBoundaryDoc = await fetch(`${bridge.url}/document?sessionId=${encodeURIComponent(spaceBoundaryId)}`, {
        headers: { Authorization: `Bearer ${bridge.token}` },
      });
      expect(spaceBoundaryDoc.status).toBe(200);

      // Strict non-integer, null, and unsafe-integer uiRevision validation -> 400
      for (const badVal of ['7', null, 1e21, -1, 1.5]) {
        const badUiRev = await fetch(`${bridge.url}/sync-from-ui`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: 'default', uiRevision: badVal }),
        });
        expect(badUiRev.status).toBe(400);
      }

      // Pull fenceSyncSeq prevents an older unsent auto-sync from applying to MCP after Pull succeeded!
      const fencePullDoc = await fetch(
        `${bridge.url}/document?sessionId=default&clientSessionId=ui_fence_client&fenceSyncSeq=5`,
        { headers: { Authorization: `Bearer ${bridge.token}` } },
      );
      expect(fencePullDoc.status).toBe(200);
      const fencePullMeta = (await fencePullDoc.json()) as { serverEpoch: string; serverVersion: number };
      const fencedStaleAuto = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_fence_client',
          syncSeq: 4,
          uiRevision: 2,
          expectedServerEpoch: fencePullMeta.serverEpoch,
          expectedServerVersion: fencePullMeta.serverVersion,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(fencedStaleAuto.status).toBe(409);

      // Even a delayed forced Push (force: true) with syncSeq < fenceSyncSeq MUST be rejected with 409!
      const fencedStaleForce = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_fence_client',
          syncSeq: 4,
          expectedServerEpoch: fencePullMeta.serverEpoch,
          force: true,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(fencedStaleForce.status).toBe(409);

      // Non-forced uiRevision-only update on v>0 without expectedServerVersion MUST return 409!
      const unguardedUiRevOnly = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'default', uiRevision: 99 }),
      });
      expect(unguardedUiRevOnly.status).toBe(409);

      // Malformed fenceSyncSeq query params -> 400; unsafe contextSeq (1e21) -> 400; retiredClientIds blocks delayed old-connection uploads (even force:true)!
      for (const badFence of ['abc', '-1', '1e3', '9007199254740992', '']) {
        const badFenceRes = await fetch(
          `${bridge.url}/document?sessionId=default&clientSessionId=ui_x&fenceSyncSeq=${encodeURIComponent(badFence)}`,
          { headers: { Authorization: `Bearer ${bridge.token}` } },
        );
        expect(badFenceRes.status).toBe(400);
      }
      const unsafeCtxSeq = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientSessionId: 'c_unsafe', contextSeq: 1e21 }),
      });
      expect(unsafeCtxSeq.status).toBe(400);

      const retirePull = await fetch(
        `${bridge.url}/document?sessionId=default&clientSessionId=ui_new_conn&fenceSyncSeq=1&retiredClientIds=ui_old_conn`,
        { headers: { Authorization: `Bearer ${bridge.token}` } },
      );
      expect(retirePull.status).toBe(200);
      const staleOldConnUpload = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_old_conn',
          syncSeq: 2,
          expectedServerEpoch: fencePullMeta.serverEpoch,
          expectedServerVersion: fencePullMeta.serverVersion,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(staleOldConnUpload.status).toBe(409);
      const staleOldConnForce = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_old_conn',
          force: true,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(staleOldConnForce.status).toBe(409);
      const wrongEpochForce = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_new_conn',
          expectedServerEpoch: 'stale-previous-epoch',
          force: true,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(wrongEpochForce.status).toBe(409);

      // Retired client & wrong-epoch /ui-context MUST return 409 without mutating currentLayer or mutationBlockReason!
      const layerBeforeRetiredCtx = mgr.getDocument('default').currentLayer;
      const otherLayerName =
        mgr.getDocument('default').layers.find((l) => l.name !== layerBeforeRetiredCtx)?.name ?? '0';
      const retiredCtxRes = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_old_conn',
          contextSeq: 99,
          currentLayer: otherLayerName,
          syncCurrentLayer: true,
          expectedServerEpoch: fencePullMeta.serverEpoch,
          expectedServerVersion: fencePullMeta.serverVersion,
          mutationBlockReason: 'Stale Paper Space block from retired client',
        }),
      });
      expect(retiredCtxRes.status).toBe(409);
      expect(mgr.getDocument('default').currentLayer).toBe(layerBeforeRetiredCtx);
      expect(bridge.getUiContext().mutationBlockReason ?? null).not.toBe('Stale Paper Space block from retired client');

      const wrongEpochCtxRes = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_new_conn',
          contextSeq: 1,
          currentLayer: otherLayerName,
          syncCurrentLayer: true,
          expectedServerEpoch: 'stale-previous-epoch',
          expectedServerVersion: fencePullMeta.serverVersion,
          mutationBlockReason: 'Stale Paper Space block from prior epoch',
        }),
      });
      expect(wrongEpochCtxRes.status).toBe(409);
      expect(mgr.getDocument('default').currentLayer).toBe(layerBeforeRetiredCtx);
      expect(bridge.getUiContext().mutationBlockReason ?? null).not.toBe('Stale Paper Space block from prior epoch');

      // Same-client Pull fenceContextSeq rejects older delayed /ui-context and malformed fenceContextSeq -> 400!
      for (const badCtxFence of ['abc', '-1', '1e3', '9007199254740992', '']) {
        const badCtxFenceRes = await fetch(
          `${bridge.url}/document?sessionId=default&clientSessionId=ui_ctx_fence&fenceContextSeq=${encodeURIComponent(badCtxFence)}`,
          { headers: { Authorization: `Bearer ${bridge.token}` } },
        );
        expect(badCtxFenceRes.status).toBe(400);
      }
      const ctxFencePull = await fetch(
        `${bridge.url}/document?sessionId=default&clientSessionId=ui_ctx_fence&fenceContextSeq=10`,
        { headers: { Authorization: `Bearer ${bridge.token}` } },
      );
      expect(ctxFencePull.status).toBe(200);
      const staleFencedCtx = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_ctx_fence',
          contextSeq: 9,
          currentLayer: otherLayerName,
          syncCurrentLayer: true,
          expectedServerEpoch: fencePullMeta.serverEpoch,
          expectedServerVersion: fencePullMeta.serverVersion,
          mutationBlockReason: 'Stale pre-Pull Paper Space block',
        }),
      });
      expect(staleFencedCtx.status).toBe(200);
      const staleFencedCtxJson = (await staleFencedCtx.json()) as { layerSynced?: boolean; staleOrder?: boolean };
      expect(staleFencedCtxJson.layerSynced).toBe(false);
      expect(staleFencedCtxJson.staleOrder).toBe(true);
      expect(mgr.getDocument('default').currentLayer).toBe(layerBeforeRetiredCtx);
      expect(bridge.getUiContext().mutationBlockReason ?? null).not.toBe('Stale pre-Pull Paper Space block');

      // POST /retire-client immediately fences a disconnected client before any reconnect/Pull!
      const badRetire = await fetch(`${bridge.url}/retire-client`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'default', clientSessionId: '__default__' }),
      });
      expect(badRetire.status).toBe(400);
      const unknownSessionRetire = await fetch(`${bridge.url}/retire-client`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'no_such_session', clientSessionId: 'ui_im_ret' }),
      });
      expect(unknownSessionRetire.status).toBe(404);
      const okRetire = await fetch(`${bridge.url}/retire-client`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'default', clientSessionId: 'ui_immediate_retire' }),
      });
      expect(okRetire.status).toBe(200);
      const retiredDirectUpload = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_immediate_retire',
          force: true,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(retiredDirectUpload.status).toBe(409);
      const retiredDirectCtx = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_immediate_retire',
          contextSeq: 1,
          currentLayer: otherLayerName,
          syncCurrentLayer: true,
          expectedServerEpoch: fencePullMeta.serverEpoch,
          expectedServerVersion: fencePullMeta.serverVersion,
        }),
      });
      expect(retiredDirectCtx.status).toBe(409);

      // Atomic GET /document validation: a 400 on malformed fenceContextSeq MUST NOT install fenceSyncSeq!
      const atomicBadGet = await fetch(
        `${bridge.url}/document?sessionId=default&clientSessionId=ui_atomic_fence&fenceSyncSeq=50&fenceContextSeq=bad`,
        { headers: { Authorization: `Bearer ${bridge.token}` } },
      );
      expect(atomicBadGet.status).toBe(400);
      const afterAtomicBadPush = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_atomic_fence',
          syncSeq: 10,
          force: true,
        }),
      });
      expect(afterAtomicBadPush.status).toBe(200);

      // Same-syncSeq forced replay AND stale expectedServerVersion on forced Push MUST both return 409!
      const replayMetaRes = await fetch(`${bridge.url}/document?sessionId=default`, {
        headers: { Authorization: `Bearer ${bridge.token}` },
      });
      const replayMeta = (await replayMetaRes.json()) as { serverEpoch: string; serverVersion: number };
      const firstForce = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_replay_client',
          syncSeq: 20,
          expectedServerEpoch: replayMeta.serverEpoch,
          expectedServerVersion: replayMeta.serverVersion,
          force: true,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(firstForce.status).toBe(200);
      const firstForceJson = (await firstForce.json()) as { serverVersion: number };
      const exactSameSeqReplay = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_replay_client',
          syncSeq: 20,
          expectedServerEpoch: replayMeta.serverEpoch,
          force: true,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(exactSameSeqReplay.status).toBe(409);
      const staleVersionForce = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_replay_client',
          syncSeq: 21,
          expectedServerEpoch: replayMeta.serverEpoch,
          expectedServerVersion: replayMeta.serverVersion,
          force: true,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(staleVersionForce.status).toBe(409);
      const currentVersionForce = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_replay_client',
          syncSeq: 21,
          expectedServerEpoch: replayMeta.serverEpoch,
          expectedServerVersion: firstForceJson.serverVersion,
          force: true,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
        }),
      });
      expect(currentVersionForce.status).toBe(200);
      const curVerAfterForce = ((await currentVersionForce.json()) as { serverVersion: number }).serverVersion;

      // Delayed /sync-from-ui with stale contextSeq MUST NOT overwrite newer currentLayer or mutationBlockReason,
      // and retiring the owning client MUST clear its mutationBlockReason!
      const freshCtxSetup = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_ctx_owner',
          contextSeq: 50,
          currentLayer: otherLayerName,
          syncCurrentLayer: true,
          expectedServerEpoch: replayMeta.serverEpoch,
          expectedServerVersion: curVerAfterForce,
          mutationBlockReason: 'Paper Space active on owner',
        }),
      });
      expect(freshCtxSetup.status).toBe(200);
      expect(mgr.getDocument('default').currentLayer).toBe(otherLayerName);
      expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space active on owner');

      // Malformed /ui-context & /sync-from-ui uiContext field types MUST return 400 without clearing mutationBlockReason!
      for (const badBody of [
        { clientSessionId: 'ui_ctx_owner', mutationBlockReason: false },
        { clientSessionId: 'ui_ctx_owner', currentLayer: 123 },
        { clientSessionId: 'ui_ctx_owner', activeSpace: 42 },
        { clientSessionId: 'ui_ctx_owner', syncCurrentLayer: 'true' },
        { clientSessionId: 'ui_ctx_owner', selectedIds: 'not-array' },
        { clientSessionId: 'ui_ctx_owner', selectedIds: [123] },
      ]) {
        const badCtxResp = await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(badBody),
        });
        expect(badCtxResp.status).toBe(400);
      }
      expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space active on owner');
      const badSyncUiCtx = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_ctx_owner',
          force: true,
          uiContext: { mutationBlockReason: false },
        }),
      });
      expect(badSyncUiCtx.status).toBe(400);

      const staleSyncDoc = { ...mgr.getDocument('default'), currentLayer: layerBeforeRetiredCtx };
      const staleCtxSyncRes = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_ctx_owner',
          syncSeq: 5,
          contextSeq: 49,
          expectedServerEpoch: replayMeta.serverEpoch,
          expectedServerVersion: curVerAfterForce,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: staleSyncDoc }),
          uiContext: {
            currentLayer: layerBeforeRetiredCtx,
            mutationBlockReason: null,
          },
        }),
      });
      expect(staleCtxSyncRes.status).toBe(200);
      expect(mgr.getDocument('default').currentLayer).toBe(otherLayerName);
      expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space active on owner');

      const retireOwnerRes = await fetch(`${bridge.url}/retire-client`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'default', clientSessionId: 'ui_ctx_owner' }),
      });
      expect(retireOwnerRes.status).toBe(200);
      expect(bridge.getUiContext().mutationBlockReason).toBeNull();

      // General non-layer-syncing /ui-context (contextSeq=2, layerSynced:false) arriving BEFORE /sync-from-ui (contextSeq=1)
      // MUST NOT preserve an older/blank server layer over the uploaded document's active layer!
      const nonBoolForceRes = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'default', force: 'true' }),
      });
      expect(nonBoolForceRes.status).toBe(400);

      const verBeforeInitRace = ((await staleCtxSyncRes.json()) as { serverVersion: number }).serverVersion;
      const initRaceSelId = mgr.getDocument('default').entities[0]!.id;
      const nonLayerCtxFirst = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_init_layer_race',
          contextSeq: 2,
          currentLayer: layerBeforeRetiredCtx,
          selectedIds: [initRaceSelId],
        }),
      });
      expect(nonLayerCtxFirst.status).toBe(200);
      const nonLayerCtxJson = (await nonLayerCtxFirst.json()) as { layerSynced?: boolean };
      expect(nonLayerCtxJson.layerSynced).toBe(false);

      const delayedInitDoc = { ...mgr.getDocument('default'), currentLayer: layerBeforeRetiredCtx };
      const delayedInitUpload = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_init_layer_race',
          syncSeq: 1,
          contextSeq: 1,
          expectedServerEpoch: replayMeta.serverEpoch,
          expectedServerVersion: verBeforeInitRace,
          projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: delayedInitDoc }),
          uiContext: { currentLayer: layerBeforeRetiredCtx, selectedIds: [], mutationBlockReason: null },
        }),
      });
      expect(delayedInitUpload.status).toBe(200);
      expect(mgr.getDocument('default').currentLayer).toBe(layerBeforeRetiredCtx);
      // Out-of-order upload MUST ALSO align latestUiContext.currentLayer with committed doc layer while preserving newer valid selection!
      expect(bridge.getUiContext().currentLayer).toBe(layerBeforeRetiredCtx);
      expect(bridge.getUiContext().selectedIds).toEqual([initRaceSelId]);
      const addedAfterInitRace = await executeAgentTool(mgr, 'cad_add_entities', {
        sessionId: 'default',
        entities: [{ type: 'circle', center: { x: 10, y: 10 }, radius: 5 }],
      });
      expect(addedAfterInitRace.ok).toBe(true);
      const lastEntityAfterInitRace = mgr.getDocument('default').entities.slice(-1)[0];
      expect(lastEntityAfterInitRace?.layer).toBe(layerBeforeRetiredCtx);

      // Two-client mutationBlockReason ownership: selection-only update from Client B MUST NOT steal block ownership from Client A!
      const ownerASetsBlock = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_block_owner_a',
          contextSeq: 1,
          mutationBlockReason: 'Paper Space active on A',
        }),
      });
      expect(ownerASetsBlock.status).toBe(200);
      expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space active on A');
      const clientBSelOnly = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_sel_only_b',
          contextSeq: 1,
          selectedIds: ['e1'],
        }),
      });
      expect(clientBSelOnly.status).toBe(200);
      expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space active on A');
      // Even when Client B explicitly sends mutationBlockReason: null (as the real UI does in Model Space!), Client A's block MUST remain active!
      const clientBExplicitNull = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_sel_only_b',
          contextSeq: 2,
          selectedIds: ['e1', 'e2'],
          mutationBlockReason: null,
        }),
      });
      expect(clientBExplicitNull.status).toBe(200);
      expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space active on A');
      const retireClientA = await fetch(`${bridge.url}/retire-client`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'default', clientSessionId: 'ui_block_owner_a' }),
      });
      expect(retireClientA.status).toBe(200);
      expect(bridge.getUiContext().mutationBlockReason).toBeNull();

      // Cross-client layer preservation at same serverVersion: Client B's acknowledged /ui-context layer change
      // MUST NOT be reverted by Client A's delayed non-forced auto-sync prepared against that same version!
      const crossClientMetaRes = await fetch(`${bridge.url}/document?sessionId=default`, {
        headers: { Authorization: `Bearer ${bridge.token}` },
      });
      const crossClientMeta = (await crossClientMetaRes.json()) as { serverEpoch: string; serverVersion: number };
      expect(mgr.getDocument('default').currentLayer).toBe(layerBeforeRetiredCtx);
      const clientBFlipsLayer = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_peer_layer_b',
          contextSeq: 1,
          currentLayer: otherLayerName,
          syncCurrentLayer: true,
          expectedServerEpoch: crossClientMeta.serverEpoch,
          expectedServerVersion: crossClientMeta.serverVersion,
        }),
      });
      expect(clientBFlipsLayer.status).toBe(200);
      expect(((await clientBFlipsLayer.json()) as { layerSynced?: boolean }).layerSynced).toBe(true);
      expect(mgr.getDocument('default').currentLayer).toBe(otherLayerName);
      const clientADelayedUpload = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_peer_layer_a',
          syncSeq: 1,
          contextSeq: 1,
          expectedServerEpoch: crossClientMeta.serverEpoch,
          expectedServerVersion: crossClientMeta.serverVersion,
          projectJson: JSON.stringify({
            format: 'Free2dCad',
            version: '1.0',
            document: { ...mgr.getDocument('default'), currentLayer: layerBeforeRetiredCtx },
          }),
          uiContext: { currentLayer: layerBeforeRetiredCtx, selectedIds: [] },
        }),
      });
      expect(clientADelayedUpload.status).toBe(200);
      expect(mgr.getDocument('default').currentLayer).toBe(otherLayerName);
      expect(bridge.getUiContext().currentLayer).toBe(otherLayerName);

      // Retiring the peer client that synced a layer clears lastLayerSyncMeta so an active client's upload is NOT overridden!
      const retireLayerMetaRes = await fetch(`${bridge.url}/document?sessionId=default`, {
        headers: { Authorization: `Bearer ${bridge.token}` },
      });
      const retireLayerMeta = (await retireLayerMetaRes.json()) as { serverEpoch: string; serverVersion: number };
      const peerCFlipsLayer = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_peer_retiring_c',
          contextSeq: 1,
          currentLayer: layerBeforeRetiredCtx,
          syncCurrentLayer: true,
          expectedServerEpoch: retireLayerMeta.serverEpoch,
          expectedServerVersion: retireLayerMeta.serverVersion,
        }),
      });
      expect(peerCFlipsLayer.status).toBe(200);
      expect(mgr.getDocument('default').currentLayer).toBe(layerBeforeRetiredCtx);
      const retirePeerC = await fetch(`${bridge.url}/retire-client`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'default', clientSessionId: 'ui_peer_retiring_c' }),
      });
      expect(retirePeerC.status).toBe(200);
      const activeDUpload = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_active_d',
          syncSeq: 1,
          contextSeq: 1,
          expectedServerEpoch: retireLayerMeta.serverEpoch,
          expectedServerVersion: retireLayerMeta.serverVersion,
          projectJson: JSON.stringify({
            format: 'Free2dCad',
            version: '1.0',
            document: { ...mgr.getDocument('default'), currentLayer: otherLayerName },
          }),
          uiContext: { currentLayer: otherLayerName, selectedIds: [] },
        }),
      });
      expect(activeDUpload.status).toBe(200);
      expect(mgr.getDocument('default').currentLayer).toBe(otherLayerName);
      expect(bridge.getUiContext().currentLayer).toBe(otherLayerName);

      // Multi-peer layer confirmation: when BOTH peer E and peer F acknowledge the same layer at version V and E retires,
      // peer F's acknowledgement MUST still protect that layer from Client G's older snapshot upload at version V!
      const multiPeerMetaRes = await fetch(`${bridge.url}/document?sessionId=default`, {
        headers: { Authorization: `Bearer ${bridge.token}` },
      });
      const multiPeerMeta = (await multiPeerMetaRes.json()) as { serverEpoch: string; serverVersion: number };
      const peerEFlips = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_multi_peer_e',
          contextSeq: 1,
          currentLayer: layerBeforeRetiredCtx,
          syncCurrentLayer: true,
          expectedServerEpoch: multiPeerMeta.serverEpoch,
          expectedServerVersion: multiPeerMeta.serverVersion,
        }),
      });
      expect(peerEFlips.status).toBe(200);
      const peerFConfirms = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_multi_peer_f',
          contextSeq: 1,
          currentLayer: layerBeforeRetiredCtx,
          syncCurrentLayer: true,
          expectedServerEpoch: multiPeerMeta.serverEpoch,
          expectedServerVersion: multiPeerMeta.serverVersion,
        }),
      });
      expect(peerFConfirms.status).toBe(200);
      expect(((await peerFConfirms.json()) as { layerSynced?: boolean }).layerSynced).toBe(true);
      await fetch(`${bridge.url}/retire-client`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'default', clientSessionId: 'ui_multi_peer_e' }),
      });
      const staleClientGUpload = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'default',
          clientSessionId: 'ui_multi_peer_g',
          syncSeq: 1,
          contextSeq: 1,
          expectedServerEpoch: multiPeerMeta.serverEpoch,
          expectedServerVersion: multiPeerMeta.serverVersion,
          projectJson: JSON.stringify({
            format: 'Free2dCad',
            version: '1.0',
            document: { ...mgr.getDocument('default'), currentLayer: otherLayerName },
          }),
          uiContext: { currentLayer: otherLayerName, selectedIds: [] },
        }),
      });
      expect(staleClientGUpload.status).toBe(200);
      expect(mgr.getDocument('default').currentLayer).toBe(layerBeforeRetiredCtx);
      expect(bridge.getUiContext().currentLayer).toBe(layerBeforeRetiredCtx);

      // Forced Push on "qa_reset" MUST NOT clear the uiRevision ceiling of distinct session "qa_reset::child",
      // AND named-session uiContext.mutationBlockReason MUST NOT leak onto session "default"!
      await executeAgentTool(mgr, 'cad_new_drawing', { sessionId: 'qa_reset', name: 'QaReset', units: 'mm' });
      await executeAgentTool(mgr, 'cad_new_drawing', { sessionId: 'qa_reset::child', name: 'QaResetChild', units: 'mm' });
      const childSet7 = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'qa_reset::child',
          uiRevision: 7,
          uiContext: { mutationBlockReason: 'Named session block should not leak' },
        }),
      });
      expect(childSet7.status).toBe(200);
      expect(bridge.getUiContext().mutationBlockReason).toBeNull();
      const parentForce = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'qa_reset', uiRevision: 1, force: true }),
      });
      expect(parentForce.status).toBe(200);
      const childLow1 = await fetch(`${bridge.url}/sync-from-ui`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'qa_reset::child', uiRevision: 1 }),
      });
      expect(childLow1.status).toBe(409);

      // GET /document?sessionId=qa_reset&fenceContextSeq=99 MUST NOT fence session "default" contextSeq!
      const namedFenceDoc = await fetch(
        `${bridge.url}/document?sessionId=qa_reset&clientSessionId=ui_cross_sess&fenceContextSeq=99`,
        { headers: { Authorization: `Bearer ${bridge.token}` } },
      );
      expect(namedFenceDoc.status).toBe(200);
      const defaultCtxAfterNamedFence = await fetch(`${bridge.url}/ui-context`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'ui_cross_sess',
          contextSeq: 1,
          selectedIds: ['e_cross'],
        }),
      });
      expect(defaultCtxAfterNamedFence.status).toBe(200);
      const defaultCtxAfterNamedFenceJson = (await defaultCtxAfterNamedFence.json()) as { staleOrder?: boolean };
      expect(defaultCtxAfterNamedFenceJson.staleOrder).toBeUndefined();
      expect(bridge.getUiContext().selectedIds).toEqual(['e_cross']);

      // /sync-from-ui strict checks: unknown session -> 404, non-integer expectedServerVersion -> 400, omitted expectedServerVersion on v>0 -> 409
      expect(
        (
          await fetch(`${bridge.url}/sync-from-ui`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: 'unknown_sync_target', uiRevision: 1 }),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(`${bridge.url}/sync-from-ui`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: 'default', expectedServerVersion: '1' }),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(`${bridge.url}/sync-from-ui`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId: 'default',
              projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument() }),
            }),
          })
        ).status,
      ).toBe(409);

      // SSE subscription strictly filters updates by sessionId and emits serverEpoch, serverVersion & basedOnUiRevision!
      const ac = new AbortController();
      const sseResp = await fetch(`${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default`, {
        signal: ac.signal,
      });
      expect(sseResp.status).toBe(200);
      const reader = sseResp.body!.getReader();
      const dec = new TextDecoder();
      const connChunk = await reader.read(); // connected event
      expect(dec.decode(connChunk.value)).toContain(bridge.serverEpoch);

      // Broadcast for a different session ("scratch") then "default"
      bridge.broadcastDocumentUpdate('scratch', mgr.getDocument(), 'Scratch update');
      bridge.broadcastDocumentUpdate('default', mgr.getDocument(), 'Default update');
      const chunk = await reader.read();
      const text = dec.decode(chunk.value);
      expect(text).toContain('Default update');
      expect(text).toContain('"basedOnUiRevision":7');
      expect(text).toContain(`"serverEpoch":"${bridge.serverEpoch}"`);
      expect(text).not.toContain('Scratch update');
      ac.abort();

      // Closing a Paper Space client's SSE stream (tab close without Disconnect) MUST immediately clear ONLY its block
      // while another Model Space client remains connected, AND a named-session SSE MUST NOT keep "default" connected/blocked!
      const acModelB = new AbortController();
      const acBlockerA = new AbortController();
      const acNamedScratch = new AbortController();
      try {
        const sseModelB = await fetch(
          `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default&clientSessionId=ui_sse_model_b`,
          { signal: acModelB.signal },
        );
        expect(sseModelB.status).toBe(200);
        await sseModelB.body!.getReader().read();

        const sseBlockerA = await fetch(
          `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default&clientSessionId=ui_sse_blocker_a`,
          { signal: acBlockerA.signal },
        );
        expect(sseBlockerA.status).toBe(200);
        await sseBlockerA.body!.getReader().read();

        const sseScratch = await fetch(
          `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=scratch&clientSessionId=ui_sse_scratch`,
          { signal: acNamedScratch.signal },
        );
        expect(sseScratch.status).toBe(200);
        await sseScratch.body!.getReader().read();

        const armBlockA = await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientSessionId: 'ui_sse_blocker_a',
            contextSeq: 1,
            mutationBlockReason: 'Paper Space active on tab A',
          }),
        });
        expect(armBlockA.status).toBe(200);
        expect(bridge.getUiContext().connected).toBe(true);
        expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space active on tab A');

        // Abruptly close tab A's SSE socket without calling /retire-client (simulates closed browser tab!)
        acBlockerA.abort();
        while (bridge.getUiContext().mutationBlockReason !== null) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(bridge.getUiContext().mutationBlockReason).toBeNull();
        expect(bridge.getUiContext().connected).toBe(true);

        // Delayed /ui-context arriving from tab A AFTER its SSE socket closed MUST return 409 and NOT re-arm its block!
        const delayedBlockAfterSseClose = await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientSessionId: 'ui_sse_blocker_a',
            contextSeq: 2,
            mutationBlockReason: 'Delayed Paper Space block after tab A closed',
          }),
        });
        expect(delayedBlockAfterSseClose.status).toBe(409);
        expect(bridge.getUiContext().mutationBlockReason).toBeNull();

        // Delayed /sync-from-ui from SSE-disconnected tab A MUST NOT re-arm block OR clobber live peer B's selection/space!
        const liveBSelId = mgr.getDocument('default').entities[0]!.id;
        await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientSessionId: 'ui_sse_model_b',
            contextSeq: 0,
            documentName: 'LiveDocB',
            activeSpace: 'model',
            selectedIds: [liveBSelId],
            camera: { x: 12, y: 34, zoom: 2 },
            visibleBBox: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
          }),
        });
        const sseSyncMeta = (await (
          await fetch(`${bridge.url}/document?sessionId=default`, {
            headers: { Authorization: `Bearer ${bridge.token}` },
          })
        ).json()) as { serverEpoch: string; serverVersion: number };
        const delayedSyncFromClosedA = await fetch(`${bridge.url}/sync-from-ui`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: 'default',
            clientSessionId: 'ui_sse_blocker_a',
            syncSeq: 1,
            contextSeq: 2,
            expectedServerEpoch: sseSyncMeta.serverEpoch,
            expectedServerVersion: sseSyncMeta.serverVersion,
            projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: mgr.getDocument('default') }),
            uiContext: {
              activeSpace: 'layout-1',
              selectedIds: ['stale_closed_a'],
              mutationBlockReason: 'Stale block via sync-from-ui after SSE close',
            },
          }),
        });
        expect(delayedSyncFromClosedA.status).toBe(200);
        expect(bridge.getUiContext().mutationBlockReason).toBeNull();
        expect(bridge.getUiContext().activeSpace).toBe('model');
        expect(bridge.getUiContext().selectedIds).toEqual([liveBSelId]);

        // Named-session cad_get_ui_context MUST return headless state for that named session (NEVER mixing default's live UI selection/name!)
        const defCircleId = mgr.getDocument('default').entities[0]?.id ?? 'shared_ent_1';
        await executeAgentTool(mgr, 'cad_new_drawing', { sessionId: 'named_ctx_iso', name: 'NamedIsoDoc', units: 'mm' });
        await executeAgentTool(mgr, 'cad_add_entities', {
          sessionId: 'named_ctx_iso',
          entities: [{ type: 'circle', center: { x: 0, y: 0 }, radius: 222 }],
        });
        const namedDoc = mgr.getDocument('named_ctx_iso');
        if (namedDoc.entities[0]) {
          namedDoc.entities[0] = { ...namedDoc.entities[0], id: defCircleId };
        }
        await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientSessionId: 'ui_sse_model_b',
            contextSeq: 1,
            documentName: 'LiveDocB',
            units: 'mm',
            selectedIds: [defCircleId],
          }),
        });
        const hostWithUi = { getUiContext: () => bridge.getUiContext() };
        const defCtxTool = await executeAgentTool(mgr, 'cad_get_ui_context', { sessionId: 'default' }, hostWithUi);
        expect(defCtxTool.ok).toBe(true);
        expect(defCtxTool.data?.connected).toBe(true);
        expect(defCtxTool.data?.selectedIds).toEqual([defCircleId]);
        const namedCtxTool = await executeAgentTool(
          mgr,
          'cad_get_ui_context',
          { sessionId: 'named_ctx_iso' },
          hostWithUi,
        );
        expect(namedCtxTool.ok).toBe(true);
        expect(namedCtxTool.data?.connected).toBe(false);
        expect(namedCtxTool.data?.documentName).toBe('NamedIsoDoc');
        expect(namedCtxTool.data?.selectedIds).toEqual([]);
        expect(namedCtxTool.data?.selectedEntities).toEqual([]);

        // When a bound tab IS open, broadcastDocumentUpdate('default', ...) MUST sync units AND prune deleted selectedIds,
        // AND a delayed /ui-context carrying an older expectedServerVersion MUST NOT revert documentName, units, or deleted selectedIds!
        const verBeforeUnitsBroadcast = (
          (await (
            await fetch(`${bridge.url}/document?sessionId=default`, {
              headers: { Authorization: `Bearer ${bridge.token}` },
            })
          ).json()) as { serverVersion: number }
        ).serverVersion;
        const docInInches = {
          ...mgr.getDocument('default'),
          name: 'ReplacedInInches',
          currentLayer: '0',
          settings: { ...mgr.getDocument('default').settings, units: 'in' as const },
          entities: [],
        };
        bridge.broadcastDocumentUpdate('default', docInInches, 'Switched units to in and cleared entities');
        expect(bridge.getUiContext().documentName).toBe('ReplacedInInches');
        expect(bridge.getUiContext().units).toBe('in');
        expect(bridge.getUiContext().currentLayer).toBe('0');
        expect(bridge.getUiContext().selectedIds).toEqual([]);
        // Delayed versioned Paper Space / non-layer /ui-context carrying stale doc metadata MUST preserve replacement doc fields while still updating safety block, space, and viewport!
        const delayedPreMutationCtx = await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientSessionId: 'ui_sse_model_b',
            contextSeq: 2,
            documentName: 'LiveDocB',
            units: 'mm',
            currentLayer: 'A-DOOR',
            activeSpace: 'layout-1',
            camera: { x: 9, y: 8, zoom: 4 },
            visibleBBox: { minX: 1, minY: 2, maxX: 3, maxY: 4 },
            mutationBlockReason: 'Paper Space delayed block',
            selectedIds: [defCircleId],
            expectedServerEpoch: bridge.serverEpoch,
            expectedServerVersion: verBeforeUnitsBroadcast,
          }),
        });
        expect(delayedPreMutationCtx.status).toBe(200);
        expect(((await delayedPreMutationCtx.json()) as { layerSynced?: boolean }).layerSynced).toBe(false);
        expect(bridge.getUiContext().documentName).toBe('ReplacedInInches');
        expect(bridge.getUiContext().units).toBe('in');
        expect(bridge.getUiContext().currentLayer).toBe('0');
        expect(bridge.getUiContext().selectedIds).toEqual([]);
        expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space delayed block');
        expect(bridge.getUiContext().activeSpace).toBe('layout-1');
        expect(bridge.getUiContext().camera).toEqual({ x: 9, y: 8, zoom: 4 });
        expect(bridge.getUiContext().visibleBBox).toEqual({ minX: 1, minY: 2, maxX: 3, maxY: 4 });
        // Future expectedServerVersion (N + 2) MUST also hit strict !== guard and preserve replacement doc metadata & pruned selection!
        const futureVerCtx = await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientSessionId: 'ui_sse_model_b',
            contextSeq: 3,
            documentName: 'FutureStaleDoc',
            units: 'cm',
            currentLayer: 'A-DOOR',
            activeSpace: 'layout-1',
            camera: { x: 11, y: 12, zoom: 5 },
            visibleBBox: { minX: 5, minY: 6, maxX: 7, maxY: 8 },
            mutationBlockReason: 'Paper Space future-version block',
            selectedIds: [defCircleId],
            expectedServerEpoch: bridge.serverEpoch,
            expectedServerVersion: verBeforeUnitsBroadcast + 3,
          }),
        });
        expect(futureVerCtx.status).toBe(200);
        expect(((await futureVerCtx.json()) as { layerSynced?: boolean }).layerSynced).toBe(false);
        expect(bridge.getUiContext().documentName).toBe('ReplacedInInches');
        expect(bridge.getUiContext().units).toBe('in');
        expect(bridge.getUiContext().currentLayer).toBe('0');
        expect(bridge.getUiContext().selectedIds).toEqual([]);
        expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space future-version block');
        expect(bridge.getUiContext().camera).toEqual({ x: 11, y: 12, zoom: 5 });
        expect(bridge.getUiContext().visibleBBox).toEqual({ minX: 5, minY: 6, maxX: 7, maxY: 8 });
        // Unversioned conflict-mode /ui-context MUST preserve authoritative documentName, units, and currentLayer while syncing selectedIds & clearing block!
        const conflictModeCtx = await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientSessionId: 'ui_sse_model_b',
            contextSeq: 4,
            documentName: 'LiveDocB',
            units: 'mm',
            currentLayer: 'A-DOOR',
            activeSpace: 'model',
            mutationBlockReason: null,
            selectedIds: [defCircleId],
          }),
        });
        expect(conflictModeCtx.status).toBe(200);
        expect(bridge.getUiContext().documentName).toBe('ReplacedInInches');
        expect(bridge.getUiContext().units).toBe('in');
        expect(bridge.getUiContext().currentLayer).toBe('0');
        expect(bridge.getUiContext().mutationBlockReason).toBeNull();
        expect(bridge.getUiContext().selectedIds).toEqual([defCircleId]);

        // 65-char space-padded "default" alias MUST canonicalize to "default" in BOTH cad_get_ui_context AND getMutationBlockReason!
        const paddedDefaultAlias = `default${' '.repeat(57)}x`;
        const paddedDefaultCtx = await executeAgentTool(
          mgr,
          'cad_get_ui_context',
          { sessionId: paddedDefaultAlias },
          hostWithUi,
        );
        expect(paddedDefaultCtx.ok).toBe(true);
        expect(paddedDefaultCtx.data?.connected).toBe(true);
        expect(paddedDefaultCtx.data?.selectedIds).toEqual([defCircleId]);
        const hostWithBlock = {
          getUiContext: () => bridge.getUiContext(),
          getMutationBlockReason: (sid: string) =>
            sid === 'default' && bridge.getUiContext().connected ? 'Paper Space blocked test' : null,
        };
        const paddedBlockedAdd = await executeAgentTool(
          mgr,
          'cad_add_entities',
          { sessionId: paddedDefaultAlias, entities: [{ type: 'point', position: { x: 0, y: 0 } }] },
          hostWithBlock,
        );
        expect(paddedBlockedAdd.ok).toBe(false);
        expect(paddedBlockedAdd.error).toContain('Paper Space blocked test');

        // Closed-tab clear payload with empty documentName/units + null camera/visibleBBox MUST stay cleared even after MCP mutates!
        await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientSessionId: 'ui_sse_model_b',
            contextSeq: 5,
            documentName: '',
            activeSpace: 'model',
            units: '',
            camera: null,
            visibleBBox: null,
            selectedIds: [],
            mutationBlockReason: null,
          }),
        });
        expect(bridge.getUiContext().documentName).toBeUndefined();
        expect(bridge.getUiContext().units).toBeUndefined();
        expect(bridge.getUiContext().camera).toBeUndefined();
        expect(bridge.getUiContext().visibleBBox).toBeNull();
        expect(bridge.getUiContext().selectedIds).toEqual([]);
        bridge.broadcastDocumentUpdate('default', mgr.getDocument('default'), 'Mutation while bound tab is closed');
        expect(bridge.getUiContext().documentName).toBeUndefined();
        expect(bridge.getUiContext().units).toBeUndefined();
        const closedTabCtxTool = await executeAgentTool(mgr, 'cad_get_ui_context', { sessionId: 'default' }, hostWithUi);
        expect(closedTabCtxTool.ok).toBe(true);
        expect(closedTabCtxTool.data?.documentName).toBeUndefined();
        expect(closedTabCtxTool.summary).toContain('(no bound drawing tab open)');

        // Multi-window delayed tab-close from window A MUST NOT wipe live open peer window B's drawing context or viewport!
        const acPeerA = new AbortController();
        const acPeerB = new AbortController();
        try {
          const ssePeerA = await fetch(
            `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default&clientSessionId=ui_peer_close_a`,
            { signal: acPeerA.signal },
          );
          const ssePeerB = await fetch(
            `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default&clientSessionId=ui_peer_open_b`,
            { signal: acPeerB.signal },
          );
          expect(ssePeerA.status).toBe(200);
          expect(ssePeerB.status).toBe(200);
          await ssePeerA.body!.getReader().read();
          await ssePeerB.body!.getReader().read();

          const verBeforePeerClose = (
            (await (
              await fetch(`${bridge.url}/document?sessionId=default`, {
                headers: { Authorization: `Bearer ${bridge.token}` },
              })
            ).json()) as { serverVersion: number }
          ).serverVersion;
          // Both peers report Paper21 open; peer A also arms a local block
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 1,
              documentName: 'Paper21',
              units: 'mm',
              activeSpace: 'layout-1',
              mutationBlockReason: 'Paper Space on peer A',
              camera: { x: 1, y: 2, zoom: 1 },
              visibleBBox: { minX: 0, minY: 0, maxX: 10, maxY: 10 },
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verBeforePeerClose,
            }),
          });
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_open_b',
              contextSeq: 1,
              documentName: 'Paper21',
              units: 'mm',
              activeSpace: 'model',
              camera: { x: 50, y: 60, zoom: 2 },
              visibleBBox: { minX: 10, minY: 20, maxX: 200, maxY: 300 },
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verBeforePeerClose,
            }),
          });
          // MCP creates OpenPeer21 in inches; peer B updates its viewport for OpenPeer21
          const openPeerDoc = {
            ...mgr.getDocument('default'),
            name: 'OpenPeer21',
            currentLayer: '0',
            settings: { ...mgr.getDocument('default').settings, units: 'in' as const },
            entities: [],
          };
          bridge.broadcastDocumentUpdate('default', openPeerDoc, 'Created OpenPeer21 in inches');
          const verOpenPeer = verBeforePeerClose + 1;
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_open_b',
              contextSeq: 2,
              documentName: 'OpenPeer21',
              units: 'in',
              currentLayer: '0',
              activeSpace: 'model',
              camera: { x: 55, y: 66, zoom: 3 },
              visibleBBox: { minX: 15, minY: 25, maxX: 350, maxY: 450 },
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verOpenPeer,
            }),
          });
          // Peer A's delayed closed-tab clear (both versioned AND unversioned reconnect clear) MUST clear A's block while keeping peer B's live context intact!
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 2,
              documentName: '',
              activeSpace: 'model',
              units: '',
              camera: null,
              visibleBBox: null,
              selectedIds: [],
              mutationBlockReason: null,
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verBeforePeerClose,
            }),
          });
          expect(bridge.getUiContext().documentName).toBe('OpenPeer21');
          expect(bridge.getUiContext().units).toBe('in');
          expect(bridge.getUiContext().camera).toEqual({ x: 55, y: 66, zoom: 3 });
          expect(bridge.getUiContext().visibleBBox).toEqual({ minX: 15, minY: 25, maxX: 350, maxY: 450 });
          expect(bridge.getUiContext().mutationBlockReason).toBeNull();
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 3,
              documentName: '',
              activeSpace: 'model',
              units: '',
              camera: null,
              visibleBBox: null,
              selectedIds: [],
              mutationBlockReason: null,
              expectedServerEpoch: bridge.serverEpoch,
            }),
          });
          expect(bridge.getUiContext().documentName).toBe('OpenPeer21');
          expect(bridge.getUiContext().units).toBe('in');
          expect(bridge.getUiContext().visibleBBox).toEqual({ minX: 15, minY: 25, maxX: 350, maxY: 450 });

          // Even when peer A was the latest reporter before closing its tab, closing A falls back to peer B's live context!
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 4,
              documentName: 'OpenPeer21',
              units: 'in',
              activeSpace: 'model',
              camera: { x: 99, y: 99, zoom: 9 },
              visibleBBox: { minX: 1, minY: 1, maxX: 9, maxY: 9 },
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verOpenPeer,
            }),
          });
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 5,
              documentName: '',
              activeSpace: 'model',
              units: '',
              camera: null,
              visibleBBox: null,
              selectedIds: [],
              mutationBlockReason: null,
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verOpenPeer,
            }),
          });
          expect(bridge.getUiContext().documentName).toBe('OpenPeer21');
          expect(bridge.getUiContext().units).toBe('in');
          expect(bridge.getUiContext().camera).toEqual({ x: 55, y: 66, zoom: 3 });
          expect(bridge.getUiContext().visibleBBox).toEqual({ minX: 15, minY: 25, maxX: 350, maxY: 450 });

          // Two-window distinct selection + stale-version /ui-context MUST retain sender's own pruned selection (NEVER bleed closed peer's selection)!
          const twoLineDoc = {
            ...mgr.getDocument('default'),
            name: 'TwoPeerSel',
            currentLayer: '0',
            settings: { ...mgr.getDocument('default').settings, units: 'mm' as const },
            entities: [
              { id: 'ent_left', type: 'point' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, position: { x: 0, y: 0 } },
              { id: 'ent_right', type: 'point' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, position: { x: 100, y: 0 } },
            ],
          };
          bridge.broadcastDocumentUpdate('default', twoLineDoc, 'Loaded two-entity doc');
          const verTwoLine = verOpenPeer + 1;
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 6,
              documentName: 'TwoPeerSel',
              units: 'mm',
              activeSpace: 'model',
              camera: { x: 10, y: 10, zoom: 2 },
              visibleBBox: { minX: 0, minY: 0, maxX: 50, maxY: 50 },
              selectedIds: ['ent_left'],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verTwoLine,
            }),
          });
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_open_b',
              contextSeq: 3,
              documentName: 'TwoPeerSel',
              units: 'mm',
              activeSpace: 'model',
              camera: { x: 80, y: 10, zoom: 2 },
              visibleBBox: { minX: 50, minY: 0, maxX: 150, maxY: 50 },
              selectedIds: ['ent_right'],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verTwoLine,
            }),
          });
          // MCP adds a 3rd entity (v+1, keeping ent_left & ent_right); peer B refreshes at v+1 with ent_right
          const threeLineDoc = {
            ...twoLineDoc,
            entities: [
              ...twoLineDoc.entities,
              { id: 'ent_third', type: 'point' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, position: { x: 50, y: 50 } },
            ],
          };
          bridge.broadcastDocumentUpdate('default', threeLineDoc, 'Added 3rd entity');
          const verThreeLine = verTwoLine + 1;
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_open_b',
              contextSeq: 4,
              documentName: 'TwoPeerSel',
              units: 'mm',
              activeSpace: 'model',
              camera: { x: 80, y: 10, zoom: 2 },
              visibleBBox: { minX: 50, minY: 0, maxX: 150, maxY: 50 },
              selectedIds: ['ent_right'],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verThreeLine,
            }),
          });
          // Peer A's delayed stale zoom (expectedServerVersion = verTwoLine) arrives, then peer B closes its tab!
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 7,
              documentName: 'TwoPeerSel',
              units: 'mm',
              activeSpace: 'model',
              camera: { x: 12, y: 14, zoom: 5 },
              visibleBBox: { minX: 2, minY: 2, maxX: 22, maxY: 22 },
              selectedIds: ['ent_left'],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verTwoLine,
            }),
          });
          expect(bridge.getUiContext().camera).toEqual({ x: 12, y: 14, zoom: 5 });
          expect(bridge.getUiContext().selectedIds).toEqual(['ent_left']);
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_open_b',
              contextSeq: 5,
              documentName: '',
              activeSpace: 'model',
              units: '',
              camera: null,
              visibleBBox: null,
              selectedIds: [],
              mutationBlockReason: null,
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verThreeLine,
            }),
          });
          expect(bridge.getUiContext().camera).toEqual({ x: 12, y: 14, zoom: 5 });
          expect(bridge.getUiContext().selectedIds).toEqual(['ent_left']);

          // Stale Paper Space request with empty selection from peer B after peer A selected a polyline MUST NOT inherit A's closed-drawing selection!
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_open_b',
              contextSeq: 6,
              documentName: 'TwoPeerSel',
              units: 'mm',
              activeSpace: 'model',
              camera: { x: 0, y: 0, zoom: 1 },
              visibleBBox: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verThreeLine,
            }),
          });
          const replacementPolyDoc = {
            ...threeLineDoc,
            name: 'ReplacementPolyDoc',
            entities: [
              {
                id: 'ent_poly_a',
                type: 'polyline' as const,
                layer: '0',
                color: 'BYLAYER',
                linetype: 'BYLAYER',
                lineweight: -1,
                ltscale: 1,
                visible: true,
                vertices: [
                  { x: 0, y: 0 },
                  { x: 10, y: 20 },
                ],
                closed: false,
              },
            ],
          };
          bridge.broadcastDocumentUpdate('default', replacementPolyDoc, 'Replaced with single polyline');
          const verReplPoly = verThreeLine + 1;
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 8,
              documentName: 'ReplacementPolyDoc',
              units: 'mm',
              activeSpace: 'model',
              camera: { x: 10, y: 20, zoom: 3 },
              visibleBBox: { minX: 0, minY: 0, maxX: 40, maxY: 40 },
              selectedIds: ['ent_poly_a'],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verReplPoly,
            }),
          });
          // Stale partial /ui-context omitting documentName with selectedIds: [] MUST persist empty selection in peer A's snapshot!
          const verReplPoly2 = verReplPoly + 1;
          bridge.broadcastDocumentUpdate('default', replacementPolyDoc, 'Retained polyline on version bump');
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 9,
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verReplPoly,
            }),
          });
          expect(bridge.getUiContext().selectedIds).toEqual([]);
          // Explicitly cleared viewport (camera: null, visibleBBox: null) on A MUST NOT inherit peer B's viewport when A omits viewport fields!
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 10,
              documentName: 'ReplacementPolyDoc',
              camera: null,
              visibleBBox: null,
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verReplPoly2,
            }),
          });
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_open_b',
              contextSeq: 7,
              documentName: 'ReplacementPolyDoc',
              units: 'mm',
              activeSpace: 'model',
              camera: { x: 81, y: 72, zoom: 4 },
              visibleBBox: { minX: 5, minY: 6, maxX: 85, maxY: 76 },
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verReplPoly2,
            }),
          });
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 11,
              documentName: 'ReplacementPolyDoc',
              selectedIds: ['ent_poly_a'],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verReplPoly2,
            }),
          });
          expect(bridge.getUiContext().selectedIds).toEqual(['ent_poly_a']);
          expect(bridge.getUiContext().camera).toBeUndefined();
          expect(bridge.getUiContext().visibleBBox).toBeNull();
          // Re-verify stale partial deselection persists after peer B reports and closes its tab!
          const verReplPoly3 = verReplPoly2 + 1;
          bridge.broadcastDocumentUpdate('default', replacementPolyDoc, 'Second polyline-retaining version bump');
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 12,
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verReplPoly2,
            }),
          });
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_open_b',
              contextSeq: 8,
              documentName: 'ReplacementPolyDoc',
              camera: { x: 81, y: 72, zoom: 4 },
              visibleBBox: { minX: 5, minY: 6, maxX: 85, maxY: 76 },
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verReplPoly3,
            }),
          });
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_open_b',
              contextSeq: 9,
              documentName: '',
              activeSpace: 'model',
              units: '',
              camera: null,
              visibleBBox: null,
              selectedIds: [],
              mutationBlockReason: null,
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verReplPoly3,
            }),
          });
          expect(bridge.getUiContext().selectedIds).toEqual([]);
          // Restore peer A selection & peer B open before stale Paper Space + peer close check
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 13,
              documentName: 'ReplacementPolyDoc',
              units: 'mm',
              activeSpace: 'model',
              camera: { x: 10, y: 20, zoom: 3 },
              visibleBBox: { minX: 0, minY: 0, maxX: 40, maxY: 40 },
              selectedIds: ['ent_poly_a'],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verReplPoly3,
            }),
          });
          // Peer B's stale Paper Space request (verThreeLine, selectedIds: []) arrives, then Peer A closes its tab!
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_open_b',
              contextSeq: 10,
              documentName: 'TwoPeerSel',
              units: 'mm',
              activeSpace: 'layout-1',
              mutationBlockReason: 'Paper Space on peer B',
              camera: { x: 7, y: 8, zoom: 1 },
              visibleBBox: { minX: 0, minY: 0, maxX: 50, maxY: 50 },
              selectedIds: [],
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verThreeLine,
            }),
          });
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_peer_close_a',
              contextSeq: 14,
              documentName: '',
              activeSpace: 'model',
              units: '',
              camera: null,
              visibleBBox: null,
              selectedIds: [],
              mutationBlockReason: null,
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: verReplPoly3,
            }),
          });
          expect(bridge.getUiContext().documentName).toBe('ReplacementPolyDoc');
          expect(bridge.getUiContext().activeSpace).toBe('layout-1');
          expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space on peer B');
          expect(bridge.getUiContext().selectedIds).toEqual([]);

          // Retiring the last open peer via /retire-client while its SSE socket is still open alongside closed-tab peers MUST clear documentName immediately!
          const retireOpenPeerRes = await fetch(`${bridge.url}/retire-client`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: 'default', clientSessionId: 'ui_peer_open_b' }),
          });
          expect(retireOpenPeerRes.status).toBe(200);
          expect(bridge.getUiContext().documentName).toBeUndefined();
          expect(bridge.getUiContext().mutationBlockReason).toBeNull();
          expect(bridge.getUiContext().visibleBBox).toBeNull();
        } finally {
          acPeerA.abort();
          acPeerB.abort();
        }
        // Once both peer A and peer B close SSE while ui_sse_model_b has no bound tab open, live context clears back to closed-tab state!
        while (bridge.getUiContext().documentName !== undefined) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(bridge.getUiContext().documentName).toBeUndefined();
        expect(bridge.getUiContext().units).toBeUndefined();
        expect(bridge.getUiContext().visibleBBox).toBeNull();

        // ID-omitted SSE stream disconnect MUST clear __default__ block immediately, reject delayed /ui-context with 409, and recover on reconnect!
        const acAnon = new AbortController();
        try {
          const sseAnon = await fetch(
            `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default`,
            { signal: acAnon.signal },
          );
          expect(sseAnon.status).toBe(200);
          await sseAnon.body!.getReader().read();
          const anonArm = await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ mutationBlockReason: 'TRACE active on anonymous client' }),
          });
          expect(anonArm.status).toBe(200);
          expect(bridge.getUiContext().mutationBlockReason).toBe('TRACE active on anonymous client');
        } finally {
          acAnon.abort();
        }
        while (bridge.getUiContext().mutationBlockReason !== null) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(bridge.getUiContext().mutationBlockReason).toBeNull();
        const delayedAnonCtx = await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mutationBlockReason: 'BEDIT delayed from closed anonymous client' }),
        });
        expect(delayedAnonCtx.status).toBe(409);
        expect(bridge.getUiContext().mutationBlockReason).toBeNull();
        const acAnonReconnect = new AbortController();
        try {
          const sseAnon2 = await fetch(
            `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default`,
            { signal: acAnonReconnect.signal },
          );
          expect(sseAnon2.status).toBe(200);
          await sseAnon2.body!.getReader().read();
          const freshAnonCtx = await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ mutationBlockReason: 'TRACE re-armed on anonymous reconnect' }),
          });
          expect(freshAnonCtx.status).toBe(200);
          expect(bridge.getUiContext().mutationBlockReason).toBe('TRACE re-armed on anonymous reconnect');
        } finally {
          acAnonReconnect.abort();
        }
        while (bridge.getUiContext().mutationBlockReason !== null) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(bridge.getUiContext().mutationBlockReason).toBeNull();

        // Reconnecting tab A's SSE stream clears its disconnected state so fresh /ui-context works again!
        const acBlockerAReconnect = new AbortController();
        try {
          const sseBlockerA2 = await fetch(
            `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default&clientSessionId=ui_sse_blocker_a`,
            { signal: acBlockerAReconnect.signal },
          );
          expect(sseBlockerA2.status).toBe(200);
          await sseBlockerA2.body!.getReader().read();
          const freshCtxAfterReconnect = await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_sse_blocker_a',
              contextSeq: 3,
              mutationBlockReason: 'Paper Space re-armed on reconnect',
            }),
          });
          expect(freshCtxAfterReconnect.status).toBe(200);
          expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space re-armed on reconnect');
        } finally {
          acBlockerAReconnect.abort();
        }
        while (bridge.getUiContext().mutationBlockReason !== null) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(bridge.getUiContext().mutationBlockReason).toBeNull();

        // Close last "default" SSE stream while "scratch" SSE remains open: "default" MUST report connected=false & clear blocks!
        await fetch(`${bridge.url}/ui-context`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientSessionId: 'ui_sse_model_b',
            contextSeq: 6,
            mutationBlockReason: 'Paper Space active on tab B',
          }),
        });
        expect(bridge.getUiContext().mutationBlockReason).toBe('Paper Space active on tab B');
        acModelB.abort();
        while (bridge.getUiContext().connected) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(bridge.getUiContext().connected).toBe(false);
        expect(bridge.getUiContext().mutationBlockReason).toBeNull();

        // Retiring the sole connected default client via /retire-client while its SSE socket remains open MUST immediately clear connected + documentName + viewport!
        const acSoleRetire = new AbortController();
        try {
          const sseSole = await fetch(
            `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default&clientSessionId=ui_sole_retire_client`,
            { signal: acSoleRetire.signal },
          );
          expect(sseSole.status).toBe(200);
          await sseSole.body!.getReader().read();
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_sole_retire_client',
              contextSeq: 1,
              documentName: 'SoleDoc',
              units: 'mm',
              camera: { x: 1, y: 2, zoom: 3 },
              visibleBBox: { minX: 0, minY: 0, maxX: 10, maxY: 10 },
              mutationBlockReason: 'Paper Space on sole client',
              selectedIds: [],
            }),
          });
          expect(bridge.getUiContext().connected).toBe(true);
          expect(bridge.getUiContext().documentName).toBeDefined();
          const soleRetireRes = await fetch(`${bridge.url}/retire-client`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: 'default', clientSessionId: 'ui_sole_retire_client' }),
          });
          expect(soleRetireRes.status).toBe(200);
          expect(bridge.getUiContext().connected).toBe(false);
          expect(bridge.getUiContext().documentName).toBeUndefined();
          expect(bridge.getUiContext().camera).toBeUndefined();
          expect(bridge.getUiContext().visibleBBox).toBeNull();
          expect(bridge.getUiContext().mutationBlockReason).toBeNull();
        } finally {
          acSoleRetire.abort();
        }

        // Abrupt sole-client SSE drop MUST clear shared context so a fresh client connecting & sending partial /ui-context NEVER inherits dead selection/viewport/space!
        const acCrashC = new AbortController();
        try {
          const sseCrashC = await fetch(
            `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default&clientSessionId=ui_crash_c`,
            { signal: acCrashC.signal },
          );
          expect(sseCrashC.status).toBe(200);
          await sseCrashC.body!.getReader().read();
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_crash_c',
              contextSeq: 1,
              documentName: 'CrashedDocC',
              units: 'mm',
              activeSpace: 'layout-7',
              camera: { x: 77, y: 88, zoom: 5 },
              visibleBBox: { minX: 1, minY: 2, maxX: 30, maxY: 40 },
              selectedIds: ['ent_poly_a'],
            }),
          });
          expect(bridge.getUiContext().selectedIds).toEqual(['ent_poly_a']);
        } finally {
          acCrashC.abort();
        }
        while (bridge.getUiContext().connected) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(bridge.getUiContext().connected).toBe(false);
        expect(bridge.getUiContext().documentName).toBeUndefined();
        expect(bridge.getUiContext().selectedIds).toEqual([]);
        expect(bridge.getUiContext().camera).toBeUndefined();
        expect(bridge.getUiContext().visibleBBox).toBeNull();
        expect(bridge.getUiContext().activeSpace).toBe('model');

        const acFreshD = new AbortController();
        try {
          const sseFreshD = await fetch(
            `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default&clientSessionId=ui_fresh_d`,
            { signal: acFreshD.signal },
          );
          expect(sseFreshD.status).toBe(200);
          await sseFreshD.body!.getReader().read();
          expect(bridge.getUiContext().connected).toBe(true);
          expect(bridge.getUiContext().documentName).toBeUndefined();
          expect(bridge.getUiContext().selectedIds).toEqual([]);
          expect(bridge.getUiContext().camera).toBeUndefined();
          expect(bridge.getUiContext().visibleBBox).toBeNull();
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_fresh_d',
              contextSeq: 1,
              documentName: 'FreshDocD',
              units: 'mm',
            }),
          });
          expect(bridge.getUiContext().selectedIds).toEqual([]);
          expect(bridge.getUiContext().camera).toBeUndefined();
          expect(bridge.getUiContext().visibleBBox).toBeNull();
          expect(bridge.getUiContext().activeSpace).toBe('model');
        } finally {
          acFreshD.abort();
        }
        while (bridge.getUiContext().connected) {
          await new Promise((r) => setTimeout(r, 25));
        }

        // Retiring active owner E while silent peer F hasn't posted /ui-context MUST clear E's metadata immediately;
        // AND a non-open / closed-tab peer sending partial /ui-context omitting documentName MUST NOT wipe an open peer's selection/viewport!
        const acOwnerE = new AbortController();
        const acSilentF = new AbortController();
        try {
          const sseOwnerE = await fetch(
            `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default&clientSessionId=ui_owner_e`,
            { signal: acOwnerE.signal },
          );
          const sseSilentF = await fetch(
            `${bridge.url}/events?token=${encodeURIComponent(bridge.token)}&sessionId=default&clientSessionId=ui_silent_f`,
            { signal: acSilentF.signal },
          );
          expect(sseOwnerE.status).toBe(200);
          expect(sseSilentF.status).toBe(200);
          await sseOwnerE.body!.getReader().read();
          await sseSilentF.body!.getReader().read();

          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_owner_e',
              contextSeq: 1,
              documentName: 'OpenDocE',
              units: 'mm',
              activeSpace: 'model',
              camera: { x: 10, y: 20, zoom: 3 },
              visibleBBox: { minX: 0, minY: 0, maxX: 40, maxY: 40 },
              selectedIds: ['ent_poly_a'],
            }),
          });
          // Non-open peer F posts partial block-arm & block-clear omitting documentName -> MUST preserve owner E's selection, space, and viewport!
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_silent_f',
              contextSeq: 1,
              mutationBlockReason: 'Dialog on F',
            }),
          });
          expect(bridge.getUiContext().mutationBlockReason).toBe('Dialog on F');
          expect(bridge.getUiContext().selectedIds).toEqual(['ent_poly_a']);
          expect(bridge.getUiContext().camera).toEqual({ x: 10, y: 20, zoom: 3 });
          expect(bridge.getUiContext().visibleBBox).toEqual({ minX: 0, minY: 0, maxX: 40, maxY: 40 });
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_silent_f',
              contextSeq: 2,
              mutationBlockReason: null,
            }),
          });
          expect(bridge.getUiContext().mutationBlockReason).toBeNull();
          expect(bridge.getUiContext().selectedIds).toEqual(['ent_poly_a']);
          expect(bridge.getUiContext().camera).toEqual({ x: 10, y: 20, zoom: 3 });
          expect(bridge.getUiContext().activeSpace).toBe('model');

          // Partial /sync-from-ui omitting documentName (with selection/camera OR mutationBlockReason) from non-open peer F MUST NOT erase open peer E's context!
          const partialSyncFromF = await fetch(`${bridge.url}/sync-from-ui`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId: 'default',
              clientSessionId: 'ui_silent_f',
              contextSeq: 3,
              expectedServerEpoch: bridge.serverEpoch,
              uiContext: {
                selectedIds: ['ent_left'],
                camera: { x: 99, y: 98, zoom: 7 },
                mutationBlockReason: 'Dialog via partial sync-from-ui',
              },
            }),
          });
          expect(partialSyncFromF.status).toBe(200);
          expect(bridge.getUiContext().documentName).toBeDefined();
          expect(bridge.getUiContext().selectedIds).toEqual(['ent_poly_a']);
          expect(bridge.getUiContext().camera).toEqual({ x: 10, y: 20, zoom: 3 });
          expect(bridge.getUiContext().visibleBBox).toEqual({ minX: 0, minY: 0, maxX: 40, maxY: 40 });
          expect(bridge.getUiContext().mutationBlockReason).toBe('Dialog via partial sync-from-ui');
          // Closing F's drawing with `{ documentName: '' }` OMITTING `mutationBlockReason` MUST clear F's stale mutation block immediately while keeping E intact!
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_silent_f',
              contextSeq: 4,
              documentName: '',
            }),
          });
          expect(bridge.getUiContext().mutationBlockReason).toBeNull();
          expect(bridge.getUiContext().selectedIds).toEqual(['ent_poly_a']);
          expect(bridge.getUiContext().camera).toEqual({ x: 10, y: 20, zoom: 3 });

          // Out-of-order (!contextIsFresh) /sync-from-ui upload removing E's selected polyline (even with a partial uiContext)
          // MUST prune deleted entity IDs from latestUiContext.selectedIds while preserving E's viewport!
          const curDocForPrune = (await (
            await fetch(`${bridge.url}/document?sessionId=default`, {
              headers: { Authorization: `Bearer ${bridge.token}` },
            })
          ).json()) as { serverVersion: number };
          const docWithoutPolyA = {
            ...mgr.getDocument('default'),
            name: 'PrunedOutOfOrderDoc',
            entities: [],
          };
          const outOfOrderPruneUpload = await fetch(`${bridge.url}/sync-from-ui`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId: 'default',
              clientSessionId: 'ui_silent_f',
              contextSeq: 3, // <= last contextSeq 4 for ui_silent_f -> !contextIsFresh!
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: curDocForPrune.serverVersion,
              projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: docWithoutPolyA }),
              uiContext: {
                activeSpace: 'layout-9',
                camera: { x: 1, y: 1, zoom: 1 },
                mutationBlockReason: 'Ignored older block',
              },
            }),
          });
          expect(outOfOrderPruneUpload.status).toBe(200);
          expect(bridge.getUiContext().documentName).toBe('PrunedOutOfOrderDoc');
          expect(bridge.getUiContext().selectedIds).toEqual([]);
          expect(bridge.getUiContext().camera).toEqual({ x: 10, y: 20, zoom: 3 });
          expect(bridge.getUiContext().mutationBlockReason).toBeNull();

          // Fresh /sync-from-ui upload whose uiContext.selectedIds references an entity absent from the uploaded projectJson
          // MUST also prune that nonexistent ID!
          const freshPruneUpload = await fetch(`${bridge.url}/sync-from-ui`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId: 'default',
              clientSessionId: 'ui_owner_e',
              contextSeq: 2,
              expectedServerEpoch: bridge.serverEpoch,
              expectedServerVersion: curDocForPrune.serverVersion + 1,
              projectJson: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: docWithoutPolyA }),
              uiContext: {
                documentName: 'PrunedOutOfOrderDoc',
                units: 'mm',
                activeSpace: 'model',
                camera: { x: 10, y: 20, zoom: 3 },
                visibleBBox: { minX: 0, minY: 0, maxX: 40, maxY: 40 },
                selectedIds: ['ent_poly_a'],
              },
            }),
          });
          expect(freshPruneUpload.status).toBe(200);
          expect(bridge.getUiContext().selectedIds).toEqual([]);

          // Retiring owner E while silent/non-open peer F remains connected MUST clear E's drawing, selection, and viewport immediately!
          const retireERes = await fetch(`${bridge.url}/retire-client`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: 'default', clientSessionId: 'ui_owner_e' }),
          });
          expect(retireERes.status).toBe(200);
          expect(bridge.getUiContext().connected).toBe(true);
          expect(bridge.getUiContext().documentName).toBeUndefined();
          expect(bridge.getUiContext().selectedIds).toEqual([]);
          expect(bridge.getUiContext().camera).toBeUndefined();
          expect(bridge.getUiContext().visibleBBox).toBeNull();

          // Single-client closed-tab `{ documentName: '' }` OMITTING `mutationBlockReason` MUST also clear that client's stale block!
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_silent_f',
              contextSeq: 5,
              documentName: 'SingleCloseBlockDoc',
              mutationBlockReason: 'Dialog F before close',
              selectedIds: ['ent_poly_a'],
            }),
          });
          expect(bridge.getUiContext().mutationBlockReason).toBe('Dialog F before close');
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_silent_f',
              contextSeq: 6,
              documentName: '',
            }),
          });
          expect(bridge.getUiContext().mutationBlockReason).toBeNull();
          expect(bridge.getUiContext().documentName).toBeUndefined();

          // Partial-only sole remaining peer F posts selection without documentName, then retires with SSE open -> MUST clear cleanly AND /health excludes retired socket!
          await fetch(`${bridge.url}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'ui_silent_f',
              contextSeq: 7,
              selectedIds: ['ent_poly_a'],
              camera: { x: 4, y: 5, zoom: 6 },
            }),
          });
          expect(bridge.getUiContext().selectedIds).toEqual(['ent_poly_a']);
          const retireFRes = await fetch(`${bridge.url}/retire-client`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: 'default', clientSessionId: 'ui_silent_f' }),
          });
          expect(retireFRes.status).toBe(200);
          expect(bridge.getUiContext().connected).toBe(false);
          expect(bridge.getUiContext().documentName).toBeUndefined();
          expect(bridge.getUiContext().selectedIds).toEqual([]);
          expect(bridge.getUiContext().camera).toBeUndefined();
          expect(bridge.getUiContext().visibleBBox).toBeNull();
          const healthAfterRetireAll = (await (await fetch(`${bridge.url}/health`)).json()) as { clients: number };
          // Only acNamedScratch remains non-retired among open SSE streams
          expect(healthAfterRetireAll.clients).toBe(1);
        } finally {
          acOwnerE.abort();
          acSilentF.abort();
        }
      } finally {
        acBlockerA.abort();
        acModelB.abort();
        acNamedScratch.abort();
      }
    } finally {
      await bridge.close();
    }
  });

  it('secures `--http-port` MCP (Bearer auth, Host/Origin/Content-Type checks, `GET //` survival) and runs stdio + CLI end-to-end', async () => {
    const mcpBin = path.join(REPO_ROOT, 'dist-agent', 'mcp-server.mjs');
    const cliBin = path.join(REPO_ROOT, 'dist-agent', 'free2dcad-cli.mjs');
    const needsRebuild = (() => {
      if (!fs.existsSync(mcpBin) || !fs.existsSync(cliBin)) return true;
      const oldestBinMtime = Math.min(fs.statSync(mcpBin).mtimeMs, fs.statSync(cliBin).mtimeMs);
      const scanDir = (dirPath: string): boolean => {
        for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
          const full = path.join(dirPath, ent.name);
          if (ent.isDirectory()) {
            if (scanDir(full)) return true;
          } else if (ent.name.endsWith('.ts') && !ent.name.endsWith('.test.ts')) {
            if (fs.statSync(full).mtimeMs > oldestBinMtime) return true;
          }
        }
        return false;
      };
      return ['mcp-server', 'cli', path.join('src', 'libs')].some((d) => scanDir(path.join(REPO_ROOT, d)));
    })();
    if (needsRebuild) {
      execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'build-agent-bins.mjs')], {
        cwd: REPO_ROOT,
        stdio: 'pipe',
      });
    }

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'f2d-e2e-'));
    try {
      // 1. Authenticated `--http-port 0 --bridge-port 0` MCP server security & real bridge hostIO checks
      const httpChild = spawn(
        process.execPath,
        [mcpBin, '--workspace', tmpDir, '--http-port', '0', '--bridge-port', '0'],
        {
          cwd: REPO_ROOT,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      try {
        const { port, token, bridgePort, bridgeToken } = await new Promise<{
          port: number;
          token: string;
          bridgePort: number;
          bridgeToken: string;
        }>((resolve, reject) => {
          let errBuf = '';
          // Wait for the announcement or the child's exit, never for a fixed time: a loaded PC can need longer
          // than any guess to start Node and the server.
          httpChild.on('exit', (code, signal) => reject(new Error(`HTTP MCP exited (${code ?? signal}) before listening: ${errBuf}`)));
          httpChild.stderr.on('data', (d) => {
            errBuf += d.toString('utf8');
            const mMcp = /http:\/\/127\.0\.0\.1:(\d+)\/mcp \(token: ([a-f0-9]+)\)/.exec(errBuf);
            const mBridge = /Live Co-pilot Bridge listening at http:\/\/127\.0\.0\.1:(\d+) \(token: ([a-f0-9]+)\)/.exec(errBuf);
            if (mMcp && mBridge) {
              resolve({
                port: Number(mMcp[1]),
                token: mMcp[2],
                bridgePort: Number(mBridge[1]),
                bridgeToken: mBridge[2],
              });
            }
          });
          httpChild.on('error', reject);
        });

        const base = `http://127.0.0.1:${port}`;
        // Unauthenticated POST -> 401
        const unauth = await fetch(`${base}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        expect(unauth.status).toBe(401);

        // Cross-origin CSRF with text/plain -> 403
        const evilOrigin = await fetch(`${base}/mcp`, {
          method: 'POST',
          headers: { Origin: 'https://evil.example', 'Content-Type': 'text/plain', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        });
        expect(evilOrigin.status).toBe(403);

        // text/plain even with valid token -> 415
        const badCt = await fetch(`${base}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
        });
        expect(badCt.status).toBe(415);

        // DNS rebinding Host header -> 403
        const dnsRebind = await sendRawHttp(
          port,
          `POST /mcp HTTP/1.1\r\nHost: evil.example\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
        );
        expect(dnsRebind).toContain('403');

        // Malformed `GET // HTTP/1.1` -> 400 and server stays alive!
        const badUrl = await sendRawHttp(port, 'GET // HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
        expect(badUrl).toContain('400');

        // Valid authenticated JSON-RPC call succeeds!
        const okCall = await fetch(`${base}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
        });
        expect(okCall.status).toBe(200);
        const okJson = (await okCall.json()) as { result?: { tools?: unknown[] } };
        expect(okJson.result?.tools).toHaveLength(14);

        // Real server.ts hostIO check: 65-char space-padded "default" alias MUST be blocked by Paper Space AND read live UI context!
        const acRealBridge = new AbortController();
        try {
          const sseReal = await fetch(
            `http://127.0.0.1:${bridgePort}/events?token=${encodeURIComponent(bridgeToken)}&sessionId=default&clientSessionId=e2e_real_client`,
            { signal: acRealBridge.signal },
          );
          expect(sseReal.status).toBe(200);
          await sseReal.body!.getReader().read();
          const armReal = await fetch(`http://127.0.0.1:${bridgePort}/ui-context`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bridgeToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientSessionId: 'e2e_real_client',
              contextSeq: 1,
              documentName: 'RealHostDoc',
              mutationBlockReason: 'Paper Space active in real hostIO test',
            }),
          });
          expect(armReal.status).toBe(200);
          const paddedAlias = `default${' '.repeat(57)}x`;
          const blockedAliasCall = await fetch(`${base}/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 5,
              method: 'tools/call',
              params: {
                name: 'cad_add_entities',
                arguments: { sessionId: paddedAlias, entities: [{ type: 'point', position: { x: 1, y: 2 } }] },
              },
            }),
          });
          expect(blockedAliasCall.status).toBe(200);
          const blockedAliasJson = (await blockedAliasCall.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
          expect(blockedAliasJson.result?.isError).toBe(true);
          expect(blockedAliasJson.result?.content?.[0]?.text).toContain('Paper Space active in real hostIO test');
        } finally {
          acRealBridge.abort();
        }
      } finally {
        httpChild.kill();
      }

      // 2. Stdio MCP: alternating newline + Content-Length (with Content-Type first!) + `--no-fs` inline DWG outside repo root!
      const mgrForDwg = new AgentSessionManager();
      await executeAgentTool(mgrForDwg, 'cad_add_entities', {
        entities: [{ type: 'circle', center: { x: 0, y: 0 }, radius: 20 }],
      });
      const dwgExp = await executeAgentTool(mgrForDwg, 'cad_save_or_export', { format: 'dwg', returnInline: true });
      const dwgB64 = String(dwgExp.data?.content);

      const stdioOut = await new Promise<string>((resolve, reject) => {
        // Run from os.tmpdir() (outside repo root!) with --no-fs to verify inline DWG WASM resolution!
        const child = spawn(process.execPath, [mcpBin, '--no-fs'], { cwd: tmpDir, stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        child.stdout.on('data', (d) => {
          out += d.toString('utf8');
        });
        child.on('error', reject);
        child.on('close', () => resolve(out));

        // Request 1: newline-delimited
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`);
        // Request 2: Content-Type before Content-Length
        const body2 = JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'cad_open', arguments: { format: 'dwg', encoding: 'base64', content: dwgB64 } },
        });
        child.stdin.write(
          `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body2, 'utf8')}\r\n\r\n${body2}`,
        );
        // Request 3: newline-delimited again (must reply newline, NOT Content-Length!)
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' })}\n`);
        child.stdin.end();
      });
      expect(stdioOut).toContain('"id":1');
      expect(stdioOut).toContain('Content-Length:');
      expect(stdioOut).toContain('"isError":false');
      expect(stdioOut.trim().endsWith('{"jsonrpc":"2.0","id":3,"result":{}}')).toBe(true);

      // 3. Fail-closed CLI & server option parsing
      expect(() => execFileSync(process.execPath, [mcpBin, '--readonly'], { stdio: 'pipe' })).toThrow();
      expect(() => execFileSync(process.execPath, [mcpBin, '--workspace', '--read-only'], { stdio: 'pipe' })).toThrow();
      expect(() => execFileSync(process.execPath, [cliBin, 'inspect', 'a.f2d', '--workspace'], { stdio: 'pipe' })).toThrow();
      expect(() => execFileSync(process.execPath, [cliBin, 'preview', 'a.f2d', 'out.svg', '--width', 'abc'], { stdio: 'pipe' })).toThrow();

      // 4. End-to-end Headless CLI (`run`, `inspect`, `convert`, `preview` SVG & PNG, `diff`)
      const scrPath = path.join(tmpDir, 'box.scr');
      const f2dPath = path.join(tmpDir, 'box.f2d');
      const dxfPath = path.join(tmpDir, 'box.dxf');
      const dwgPath = path.join(tmpDir, 'box.dwg');
      const svgPath = path.join(tmpDir, 'preview.svg');
      const pngPath = path.join(tmpDir, 'preview.png');
      await fsp.writeFile(scrPath, 'RECTANG 0,0 100,60\nCIRCLE 50,30 10\n', 'utf8');

      const runJson = JSON.parse(
        execFileSync(process.execPath, [cliBin, 'run', scrPath, '--out', f2dPath, '--json'], { encoding: 'utf8' }),
      ) as { ok: boolean };
      expect(runJson.ok).toBe(true);

      const inspectJson = JSON.parse(
        execFileSync(process.execPath, [cliBin, 'inspect', f2dPath, '--json'], { encoding: 'utf8' }),
      ) as { entityCount: number };
      expect(inspectJson.entityCount).toBe(2);

      execFileSync(process.execPath, [cliBin, 'convert', f2dPath, dxfPath], { encoding: 'utf8' });
      execFileSync(process.execPath, [cliBin, 'convert', f2dPath, dwgPath], { encoding: 'utf8' });
      const inspectDwg = JSON.parse(
        execFileSync(process.execPath, [cliBin, 'inspect', dwgPath, '--json'], { encoding: 'utf8' }),
      ) as { entityCount: number };
      expect(inspectDwg.entityCount).toBe(2);

      execFileSync(process.execPath, [cliBin, 'preview', f2dPath, svgPath, '--ids'], { encoding: 'utf8' });
      expect(await fsp.readFile(svgPath, 'utf8')).toContain('id="agent-entity-ids"');

      // On hosts with Edge/Chrome installed, PNG preview MUST produce a valid PNG binary AND leak 0 temp profile dirs!
      // CI (GitHub ubuntu + windows runners ship Chrome/Edge) always runs this. Only a local host without any
      // browser skips it, loudly, because PNG rasterization genuinely cannot work there.
      const pngBrowser = findLocalChromiumBinary();
      if (!pngBrowser && !process.env.CI) {
        console.warn(
          '[mcp.test] SKIP PNG preview check: no Edge/Chrome/Chromium executable on this host. ' +
            'It runs in CI (Verify ubuntu-latest + windows-latest); install a browser to run it locally.',
        );
      } else {
        // Use an isolated per-test temp root so concurrent test runs never collide on shared os.tmpdir()!
        const pngTmpDir = path.join(tmpDir, 'png-tmp');
        await fsp.mkdir(pngTmpDir, { recursive: true });
        execFileSync(process.execPath, [cliBin, 'preview', f2dPath, pngPath], {
          encoding: 'utf8',
          env: { ...process.env, TEMP: pngTmpDir, TMP: pngTmpDir, TMPDIR: pngTmpDir },
        });
        const pngBytes = await fsp.readFile(pngPath);
        expect(pngBytes.length).toBeGreaterThan(200);
        expect(pngBytes[0]).toBe(0x89);
        expect(pngBytes[1]).toBe(0x50);
        expect(pngBytes[2]).toBe(0x4e);
        expect(pngBytes[3]).toBe(0x47);
        const leakedPngDirs = (await fsp.readdir(pngTmpDir)).filter((n) => n.startsWith('free2dcad-png-'));
        expect(leakedPngDirs).toEqual([]);
      }

      // CLI strict per-command fail-closed flag validation
      const expectCliRejects = (args: string[]) => {
        let threw = false;
        try {
          execFileSync(process.execPath, [cliBin, ...args], { encoding: 'utf8', stdio: 'pipe' });
        } catch {
          threw = true;
        }
        expect(threw, `CLI should reject: ${args.join(' ')}`).toBe(true);
      };
      expectCliRejects(['convert', f2dPath, dxfPath, '--width', 'abc']);
      expectCliRejects(['preview', f2dPath, svgPath, '--width', '0x200']);
      expectCliRejects(['preview', f2dPath, svgPath, '--width', '200.5']);
      expectCliRejects(['run', scrPath, '--in', f2dPath, '--units', 'bogus']);
      expectCliRejects(['inspect', f2dPath, 'extra_arg']);
      expectCliRejects(['--workspace', path.join(tmpDir, 'nonexistent-dir'), 'inspect', f2dPath]);

      // JSON-RPC 2.0 strict validation (missing jsonrpc, object id, notification with id, non-object arguments, bad URI encoding)
      const disp = createMcpDispatcher(new AgentSessionManager());
      const noVer = (await disp({ id: 1, method: 'ping' })) as { error?: { code: number } };
      expect(noVer.error?.code).toBe(-32600);
      const objId = (await disp({ jsonrpc: '2.0', id: { bad: 1 }, method: 'ping' })) as { error?: { code: number } };
      expect(objId.error?.code).toBe(-32600);
      const notifWithId = (await disp({ jsonrpc: '2.0', id: 9, method: 'notifications/initialized' })) as {
        error?: { code: number };
      };
      expect(notifWithId.error?.code).toBe(-32601);
      const badArgs = (await disp({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'cad_new_drawing', arguments: 'oops' },
      })) as { error?: { code: number } };
      expect(badArgs.error?.code).toBe(-32602);
      const badUri = (await disp({
        jsonrpc: '2.0',
        id: 11,
        method: 'resources/read',
        params: { uri: 'free2dcad://session/%E0%A4%A/summary.json' },
      })) as { error?: { code: number } };
      expect(badUri.error?.code).toBe(-32602);

      const diffJson = JSON.parse(
        execFileSync(process.execPath, [cliBin, 'diff', f2dPath, f2dPath, '--json'], { encoding: 'utf8' }),
      ) as { unchangedCount: number; addedCount: number; removedCount: number };
      expect(diffJson.unchangedCount).toBe(2);
      expect(diffJson.addedCount).toBe(0);
      expect(diffJson.removedCount).toBe(0);
    } finally {
      // The PNG preview starts Edge/Chrome with TEMP in png-tmp, where a browser helper can still hold a file.
      await removeTempDir(tmpDir);
    }
  });

  it('keeps user-facing UI, metadata, manifests, licenses, checklist, and docs free of third-party CAD product branding', () => {
    expect(fs.existsSync(path.join(REPO_ROOT, 'AUTOCAD_2D_CHECKLIST.md'))).toBe(false);
    const filesToCheck = [
      'package.json',
      'index.html',
      'LICENSES.md',
      'CAD_2D_CHECKLIST.md',
      'public/manifest.webmanifest',
      'src-tauri/tauri.conf.json',
      'src-tauri/Cargo.toml',
      'src/App.tsx',
      'src/components/Ribbon.tsx',
      'src/components/CommandBar.tsx',
      'src/components/StatusBar.tsx',
      'src/components/V3Dialogs.tsx',
      'src/components/AiAssistantPanel.tsx',
      'src/libs/core/commands.ts',
      'README.md',
      'docs/RDS_DESKTOP_DEPLOYMENT.md',
      'docs/LLM_SKILL.md',
      'docs/LLM_MCP_SETUP.md',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const withoutImportsOrComments = content
        .split(/\r?\n/)
        .filter(
          (line) =>
            !/^\s*(import\s|\/\/|\*|\/\*|\{\/\*)/.test(line) &&
            !/runAutoLisp\(/.test(line) &&
            !(rel === 'README.md' && /not affiliated with/i.test(line)),
        )
        .join('\n');
      expect(withoutImportsOrComments, `Found third-party branding in ${rel}`).not.toMatch(
        /\b(AutoCAD|AutoLISP|Express Tools)\b/i,
      );
    }
  });

  it('surfaces openWarnings across all 6 CLI commands (inspect, run --in, convert, diff, preview, audit) for both partial-recovery 2048 and real public DWG', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-cli-warn-'));
    const captureCli = async (argv: string[]) => {
      let stdout = '';
      let stderr = '';
      const origOut = process.stdout.write.bind(process.stdout);
      const origErr = process.stderr.write.bind(process.stderr);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      }) as typeof process.stdout.write;
      process.stderr.write = ((chunk: string | Uint8Array) => {
        stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      }) as typeof process.stderr.write;
      try {
        const code = await runCli(argv);
        return { code, stdout, stderr };
      } finally {
        process.stdout.write = origOut;
        process.stderr.write = origErr;
      }
    };

    try {
      const dummyDwgA = path.join(tmpDir, 'partialA.dwg');
      const dummyDwgB = path.join(tmpDir, 'partialB.dwg');
      const scriptFile = path.join(tmpDir, 'noop.scr');
      const hdr = Buffer.alloc(64);
      hdr.write('AC1024', 0, 'ascii');
      fs.writeFileSync(dummyDwgA, hdr);
      fs.writeFileSync(dummyDwgB, hdr);
      fs.writeFileSync(scriptFile, 'AUDIT\n', 'utf8');

      // 1. Mock parseDwg returning recoveredWithError=2048 -> ALL 6 CLI commands MUST emit openWarnings in JSON and Warning: on stderr!
      const spy = vi.spyOn(dwgCodec, 'parseDwg').mockResolvedValue({
        doc: createMechanicalFlangeSample(),
        version: 'AC1024',
        unknownEntityCount: 0,
        recoveredWithError: 2048,
      });
      try {
        const cmds: Array<{ name: string; args: string[] }> = [
          { name: 'inspect', args: ['inspect', 'partialA.dwg', '--workspace', tmpDir] },
          { name: 'run', args: ['run', 'noop.scr', '--in', 'partialA.dwg', '--workspace', tmpDir] },
          { name: 'convert', args: ['convert', 'partialA.dwg', 'out.dxf', '--workspace', tmpDir] },
          { name: 'diff', args: ['diff', 'partialA.dwg', 'partialB.dwg', '--workspace', tmpDir] },
          { name: 'preview', args: ['preview', 'partialA.dwg', 'prev.svg', '--workspace', tmpDir] },
          { name: 'audit', args: ['audit', 'partialA.dwg', '--workspace', tmpDir] },
        ];
        for (const c of cmds) {
          const jsonRun = await captureCli([...c.args, '--json']);
          expect(jsonRun.code, `${c.name} --json exit`).toBe(0);
          const parsed = JSON.parse(jsonRun.stdout) as { openWarnings?: string[]; openWarningsByFile?: Record<string, string[]> };
          expect(
            Array.isArray(parsed.openWarnings) && parsed.openWarnings.some((w) => /LibreDWG error 2048/i.test(w)),
            `${c.name} --json missing openWarnings: ${jsonRun.stdout.slice(0, 240)}`,
          ).toBe(true);
          if (c.name === 'diff') {
            expect(parsed.openWarnings?.some((w) => w.startsWith('[partialA.dwg]'))).toBe(true);
            expect(parsed.openWarnings?.some((w) => w.startsWith('[partialB.dwg]'))).toBe(true);
            expect(parsed.openWarningsByFile?.['partialA.dwg']?.length).toBeGreaterThan(0);
            expect(parsed.openWarningsByFile?.['partialB.dwg']?.length).toBeGreaterThan(0);
          }

          const textRun = await captureCli(c.args);
          expect(textRun.code, `${c.name} text exit`).toBe(0);
          expect(textRun.stderr, `${c.name} text stderr missing warning`).toMatch(/LibreDWG error 2048/i);
        }
      } finally {
        spy.mockRestore();
      }

      // 2. Real unmocked public DWG (r2010-ac1024-example.dwg, 4 skipped non-2D entities) across inspect, convert & diff!
      const pubDwg = path.join(REPO_ROOT, 'test-lab/corpus/public/dwg/r2010-ac1024-example.dwg');
      fs.copyFileSync(pubDwg, path.join(tmpDir, 'r2010.dwg'));
      const realConv = await captureCli(['convert', 'r2010.dwg', 'r2010-out.dxf', '--json', '--workspace', tmpDir]);
      expect(realConv.code).toBe(0);
      const realConvJson = JSON.parse(realConv.stdout) as { openWarnings?: string[] };
      expect(realConvJson.openWarnings?.some((w) => /Skipped 4 unsupported DWG/i.test(w))).toBe(true);

      // 3. CLI batch security & integrity: --workspace escape rejected, duplicate stem collision rejected, existing output protected unless --overwrite
      const wsDir = path.join(tmpDir, 'ws-root');
      const outsideDir = path.join(tmpDir, 'outside-secret');
      const subA = path.join(wsDir, 'subA');
      const subB = path.join(wsDir, 'subB');
      const outDir = path.join(wsDir, 'out');
      fs.mkdirSync(subA, { recursive: true });
      fs.mkdirSync(subB, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.mkdirSync(outDir, { recursive: true });
      const sampleJson = serializeProject(createMechanicalFlangeSample());
      fs.writeFileSync(path.join(outsideDir, 'secret.f2d'), sampleJson, 'utf8');
      fs.writeFileSync(path.join(subA, 'same.f2d'), sampleJson, 'utf8');
      fs.writeFileSync(path.join(subB, 'same.f2d'), sampleJson, 'utf8');

      // Escape outside --workspace must fail closed
      await expect(
        captureCli(['batch', '../outside-secret', '--format', 'svg', '--out-dir', 'out', '--workspace', wsDir]),
      ).rejects.toThrow(/outside|workspace/i);
      expect(fs.existsSync(path.join(outDir, 'secret.svg'))).toBe(false);

      // Writing into .git inside --workspace must be blocked by the shared sandbox validator!
      await expect(
        captureCli(['batch', 'subA', '--format', 'svg', '--out-dir', '.git', '--workspace', wsDir]),
      ).rejects.toThrow(/\.git|access denied/i);
      expect(fs.existsSync(path.join(wsDir, '.git', 'same.svg'))).toBe(false);

      // Same-directory stem collision (same.f2d + same.dxf -> both map to out/same.svg) must fail preflight cleanly!
      fs.writeFileSync(path.join(subB, 'same.dxf'), '0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n', 'utf8');
      await expect(
        captureCli(['batch', 'subB', '--format', 'svg', '--out-dir', 'out', '--workspace', wsDir]),
      ).rejects.toThrow(/collision/i);

      // Clean recursive batch preserves relative subdirectory layout without clobbering
      fs.unlinkSync(path.join(subB, 'same.dxf'));
      const recRun = await captureCli(['batch', '.', '--recursive', '--format', 'svg', '--out-dir', 'out-rec', '--workspace', wsDir]);
      expect(recRun.code).toBe(0);
      expect(fs.existsSync(path.join(wsDir, 'out-rec', 'subA', 'same.svg'))).toBe(true);
      expect(fs.existsSync(path.join(wsDir, 'out-rec', 'subB', 'same.svg'))).toBe(true);

      // Single clean batch succeeds, second run without --overwrite fails, third run with --overwrite succeeds
      const okRun = await captureCli(['batch', 'subA', '--format', 'svg', '--out-dir', 'out', '--workspace', wsDir]);
      expect(okRun.code).toBe(0);
      expect(fs.existsSync(path.join(outDir, 'same.svg'))).toBe(true);
      await expect(
        captureCli(['batch', 'subA', '--format', 'svg', '--out-dir', 'out', '--workspace', wsDir]),
      ).rejects.toThrow(/exists|overwrite/i);
      const withOverwrite = await captureCli(['batch', 'subA', '--format', 'svg', '--out-dir', 'out', '--overwrite', '--workspace', wsDir]);
      expect(withOverwrite.code).toBe(0);

      // Sol R6 P1-3: batch --overwrite without --workspace MUST refuse to overwrite an input file aliased via a hardlink!
      const aliasInDir = path.join(tmpDir, 'alias-in');
      const aliasOutDir = path.join(tmpDir, 'alias-out');
      fs.mkdirSync(aliasInDir, { recursive: true });
      fs.mkdirSync(aliasOutDir, { recursive: true });
      const aliasInputPath = path.join(aliasInDir, 'part.dxf');
      const aliasOutputPath = path.join(aliasOutDir, 'part.dxf');
      const sentinelDxf = '0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n0\n0\nENDSEC\n0\nEOF\n';
      fs.writeFileSync(aliasInputPath, sentinelDxf, 'utf8');
      fs.linkSync(aliasInputPath, aliasOutputPath);
      await expect(
        captureCli(['batch', aliasInDir, '--format', 'dxf', '--out-dir', aliasOutDir, '--overwrite']),
      ).rejects.toThrow(/overwrite input source|hardlink/i);
      expect(fs.readFileSync(aliasInputPath, 'utf8')).toBe(sentinelDxf);

      // Sol R8 P2-1: batch --overwrite MUST reject writing through a symlink/junction segment inside --out-dir BEFORE dereferencing!
      const juncInDir = path.join(tmpDir, 'junc-in');
      const juncInSub = path.join(juncInDir, 'sub');
      const juncOutDir = path.join(tmpDir, 'junc-out');
      const juncRealTarget = path.join(tmpDir, 'junc-real-target');
      fs.mkdirSync(juncInSub, { recursive: true });
      fs.mkdirSync(juncOutDir, { recursive: true });
      fs.mkdirSync(juncRealTarget, { recursive: true });
      fs.writeFileSync(path.join(juncInSub, 'part.dxf'), sentinelDxf, 'utf8');
      fs.symlinkSync(juncRealTarget, path.join(juncOutDir, 'sub'), process.platform === 'win32' ? 'junction' : 'dir');
      await expect(
        captureCli(['batch', juncInDir, '--recursive', '--format', 'svg', '--out-dir', juncOutDir, '--overwrite']),
      ).rejects.toThrow(/symlink|junction/i);
      expect(fs.existsSync(path.join(juncRealTarget, 'part.svg'))).toBe(false);

      // Sol R9 P2-1: batch --overwrite MUST ALSO reject when --out-dir ITSELF is a symlink/junction!
      const rootOutJuncTarget = path.join(tmpDir, 'root-junc-target');
      const rootOutJuncLink = path.join(tmpDir, 'root-junc-out');
      fs.mkdirSync(rootOutJuncTarget, { recursive: true });
      fs.symlinkSync(rootOutJuncTarget, rootOutJuncLink, process.platform === 'win32' ? 'junction' : 'dir');
      await expect(
        captureCli(['batch', juncInSub, '--format', 'svg', '--out-dir', rootOutJuncLink, '--overwrite']),
      ).rejects.toThrow(/symlink|junction/i);
      expect(fs.existsSync(path.join(rootOutJuncTarget, 'part.svg'))).toBe(false);

      // dwg2pdf --pdf-layers --pdf-a and --tiled
      const pdfRun = await captureCli(['dwg2pdf', 'subA/same.f2d', 'out/same-layers.pdf', '--pdf-layers', '--pdf-a', '--workspace', wsDir]);
      expect(pdfRun.code).toBe(0);
      const pdfContent = fs.readFileSync(path.join(outDir, 'same-layers.pdf')).toString('latin1');
      expect(pdfContent).toContain('/OCProperties');
      expect(pdfContent).toContain('/DestOutputProfile');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
