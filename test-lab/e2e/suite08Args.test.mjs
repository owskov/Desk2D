// Suite 08 must read `--only a,b` and `--only=a,b` alike, and stop with a clear message on an unknown flag or group
// instead of silently running the whole suite (startup-cleanup-sprog-01).
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSuite08Sections, parseSuite08Args, Suite08ArgError } from './suite08Args.mjs';

const SUITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '08-cad-workflows-e2e.mjs');

describe('Suite 08 arguments', () => {
  it('reads --only with a space and with =', () => {
    expect(parseSuite08Args(['--only', 'a,b'])).toEqual({ only: 'a,b', recordHistory: false, releaseCandidate: false });
    expect(parseSuite08Args(['--only=a,b'])).toEqual({ only: 'a,b', recordHistory: false, releaseCandidate: false });
    expect(parseSuite08Args(['--record-history', '--only=core', '--release-candidate'])).toEqual({ only: 'core', recordHistory: true, releaseCandidate: true });
    expect(parseSuite08Args([])).toEqual({ only: undefined, recordHistory: false, releaseCandidate: false });
  });

  it('stops on an unknown flag, a stray word, a missing value or a second --only', () => {
    for (const argv of [['--onyl', 'a'], ['--only', 'a', 'b'], ['startup_cleanup'], ['--only'], ['--only='], ['--only', '--record-history'], ['--only', 'a', '--only=b'], ['--record-history=1']]) {
      expect(() => parseSuite08Args(argv), argv.join(' ')).toThrow(Suite08ArgError);
    }
    expect(() => parseSuite08Args(['--onyl', 'a'])).toThrow(/Unknown argument "--onyl".*--only <groups>.*--only=<groups>/);
  });

  it('names every unknown group', () => {
    const ids = ['startup_cleanup', 'command_comma'];
    expect(checkSuite08Sections('startup_cleanup, core', ids)).toEqual(['startup_cleanup', 'core']);
    expect(checkSuite08Sections('groups', ids)).toEqual(['groups']);
    expect(checkSuite08Sections('8.1a', ids)).toEqual(['8.1a']);
    expect(checkSuite08Sections('8.1a, startup_cleanup', ids)).toEqual(['8.1a', 'startup_cleanup']);
    expect(() => checkSuite08Sections('8.1b', ids)).toThrow(Suite08ArgError);
    expect(() => checkSuite08Sections('startup_clean,command_comma,nope', ids)).toThrow(/Unknown Suite 08 groups: startup_clean, nope/);
    expect(() => checkSuite08Sections(' , ', ids)).toThrow(Suite08ArgError);
    expect(() => checkSuite08Sections('groups', [])).toThrow(/No Suite 08 groups found/);
  });

  it('the suite itself exits 2 with the message before it opens a browser', () => {
    for (const [args, message] of [
      [['--only=no_such_group'], /Unknown Suite 08 group: no_such_group/],
      [['--bogus'], /Unknown argument "--bogus"/],
    ]) {
      const r = spawnSync(process.execPath, [SUITE, ...args], { encoding: 'utf8', timeout: 60000 });
      expect(r.status, `${args.join(' ')}: ${r.stdout}\n${r.stderr}`).toBe(2);
      expect(r.stderr).toMatch(message);
      expect(r.stdout).not.toMatch(/=== Suite 08/);
    }
  }, 120000);
});
