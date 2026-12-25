import { describe, expect, it } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import { stopBrowsersUsingTempDir, type BrowserCleanupDeps } from './workspaceFs';

// Card mcp-png-rest-proces: when the process lookup failed or ran past its 15 s limit, the cleanup did nothing
// and a hidden Edge could keep running. These stand-in lookups reproduce failure, timeout and a lookup that
// never answers, without starting or stopping any real process.

const NAME = 'free2dcad-png-Ab12Cd';
const TMP = path.join(os.tmpdir(), NAME);

type Reply = { fail: string } | { timeout: true } | { hang: true } | { out: string };

function harness(replies: Reply[], platform: NodeJS.Platform = 'win32') {
  const calls: { file: string; args: string[]; env?: NodeJS.ProcessEnv }[] = [];
  const kills: number[] = [];
  const logs: string[] = [];
  const deps: BrowserCleanupDeps = {
    platform,
    lookupTimeoutMs: 50,
    sleep: async () => {},
    kill: (pid) => kills.push(pid),
    log: (m) => logs.push(m),
    execFile: (file, args, options, cb) => {
      calls.push({ file, args, env: options.env });
      const reply = replies.shift() ?? { fail: 'no more replies' };
      if ('hang' in reply) return; // never answers
      if ('timeout' in reply) return cb(Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM' }), '');
      if ('fail' in reply) return cb(new Error(reply.fail), '');
      cb(null, reply.out);
    },
  };
  return { deps, calls, kills, logs };
}

describe('PNG preview cleanup: browser processes left in the temp folder', () => {
  const createdAt = Date.now() - 5_000;
  const winLine = (pid: number, startedAt: number | '') => `${pid} ${startedAt}`;

  it('tries the lookup again after a failure and a timeout, then stops only its own processes', async () => {
    const own = winLine(101, createdAt + 300);
    const older = winLine(102, createdAt - 60_000); // the same text on its command line, but started before the folder existed
    const unknown = winLine(103, ''); // start time could not be read
    const h = harness([
      { fail: 'Access denied' },
      { timeout: true },
      { out: [own, older, unknown].join('\r\n') },
      { out: [own, older, unknown].join('\r\n') },
      { out: [older, unknown].join('\r\n') },
    ]);
    expect(await stopBrowsersUsingTempDir(TMP, createdAt, h.deps)).toBe(true);
    expect(h.kills).toEqual([101]);
    expect(h.calls).toHaveLength(5);
    expect(h.logs.join('\n')).not.toMatch(/still run|could not read/);
    expect(h.logs.join('\n')).toMatch(/not stopped.*102.*103/);
  });

  it('logs clearly and stops nothing when the process list cannot be read at all', async () => {
    const h = harness([{ fail: 'WMI is broken' }, { timeout: true }, { hang: true }]);
    expect(await stopBrowsersUsingTempDir(TMP, createdAt, h.deps)).toBe(true);
    expect(h.kills).toEqual([]);
    expect(h.calls).toHaveLength(3);
    const log = h.logs.join('\n');
    expect(log).toContain(NAME);
    expect(log).toMatch(/could not read the process list after 3 attempts/);
    expect(log).toMatch(/WMI is broken.*timed out.*timed out/);
    expect(log).toMatch(/may still run/);
  });

  it('logs the processes that still run after they were stopped and checked three times', async () => {
    const own = winLine(101, createdAt + 10);
    const h = harness([{ out: own }, { out: own }, { out: own }, { out: own }, { out: own }]);
    expect(await stopBrowsersUsingTempDir(TMP, createdAt, h.deps)).toBe(true);
    expect(h.kills).toEqual([101, 101, 101]);
    expect(h.calls).toHaveLength(5);
    expect(h.logs.join('\n')).toMatch(/still run.*101/);
  });

  it('does not report a stopped process that takes a moment to end', async () => {
    const own = winLine(101, createdAt + 10);
    const h = harness([{ out: own }, { out: own }, { out: own }, { out: '' }]);
    expect(await stopBrowsersUsingTempDir(TMP, createdAt, h.deps)).toBe(true);
    expect(h.kills).toEqual([101, 101]);
    expect(h.logs).toEqual([]);
  });

  it('logs when the check after stopping cannot be read', async () => {
    const own = winLine(101, createdAt + 10);
    const h = harness([{ out: own }, { out: own }, { fail: 'gone' }, { fail: 'gone' }, { fail: 'gone' }]);
    expect(await stopBrowsersUsingTempDir(TMP, createdAt, h.deps)).toBe(true);
    expect(h.kills).toEqual([101]);
    expect(h.logs.join('\n')).toMatch(/could not check.*101/);
  });

  it('does nothing and reports nothing found when no process uses the folder', async () => {
    const h = harness([{ out: '' }]);
    expect(await stopBrowsersUsingTempDir(TMP, createdAt, h.deps)).toBe(false);
    expect(h.kills).toEqual([]);
    expect(h.logs).toEqual([]);
  });

  it('passes the folder name in an environment variable, never in the command, and never looks up by process name', async () => {
    const h = harness([{ out: '' }]);
    await stopBrowsersUsingTempDir(TMP, createdAt, h.deps);
    expect(h.calls[0].env?.D2D_PNG_TMP_NAME).toBe(NAME);
    expect(h.calls[0].args.join(' ')).not.toContain(NAME);
    expect(h.calls[0].args.join(' ')).toMatch(/CommandLine LIKE/);
    expect(h.calls[0].args.join(' ')).not.toMatch(/msedge|chrome|-Name|taskkill/i);
  });

  it('never looks up a folder that is not one of its own temp folders', async () => {
    const h = harness([{ out: winLine(101, createdAt + 10) }]);
    expect(await stopBrowsersUsingTempDir(path.join(os.tmpdir(), 'Edge'), createdAt, h.deps)).toBe(false);
    expect(h.calls).toEqual([]);
    expect(h.kills).toEqual([]);
  });

  it('on macOS and Linux reads the start time from ps and only matches its own folder on the command line', async () => {
    const ps = [
      `  201 00:03 /usr/bin/microsoft-edge --user-data-dir=/tmp/${NAME}/profile-1 --headless=new`,
      `  202 10-01:00:00 /usr/bin/microsoft-edge --user-data-dir=/tmp/${NAME}/profile-1`,
      '  203 00:01 /usr/bin/microsoft-edge --user-data-dir=/home/me/.config/edge',
    ].join('\n');
    const h = harness([{ out: ps }, { out: ps }, { out: ps.split('\n').slice(1).join('\n') }], 'linux');
    expect(await stopBrowsersUsingTempDir(`/tmp/${NAME}`, createdAt, h.deps)).toBe(true);
    expect(h.calls[0].file).toBe('ps');
    expect(h.kills).toEqual([201]);
    expect(h.logs.join('\n')).toMatch(/not stopped.*202/);
    expect(h.logs.join('\n')).not.toMatch(/203/);
  });
});
