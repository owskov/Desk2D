/**
 * Structured Desk2D Test Lab Runner with `xfail-registry.json` (`XPASS` enforcement),
 * first-attempt flake visibility (`retries = 0`), cold/warm timing metadata, and
 * capture-time redacted JSON report output under `test-lab/runs/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SecretRedactor } from './browser.mjs';
import { readAppVersionInfo } from './historyLedger.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LAB_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(LAB_ROOT, '..');
export const RUNS_DIR = path.join(LAB_ROOT, 'runs');

export function loadXfailRegistry() {
  const raw = JSON.parse(fs.readFileSync(path.join(LAB_ROOT, 'xfail-registry.json'), 'utf8'));
  const byId = new Map();
  for (const d of raw.defects || []) byId.set(d.id, d);
  return { raw, byId };
}

export class LabSuiteRunner {
  constructor(suiteName, { releaseCandidate = false, redactor = new SecretRedactor(), provenance = null } = {}) {
    this.suiteName = suiteName;
    this.releaseCandidate = releaseCandidate;
    this.redactor = redactor;
    this.provenance = provenance;
    this.registry = loadXfailRegistry();
    this.results = [];
    this.startedAt = Date.now();
  }

  /**
   * Run a test case. If `xfailDefectId` is given and registered as `status === 'xfail'`:
   *   - Failure is recorded as `XFAIL` ONLY if the error matches `xfailMatch` (preventing unrelated timeouts/crashes from turning green!).
   *   - Unexpected pass is recorded as `XPASS` and FAILS the suite so the defect is promoted to a permanent green gate!
   *   - On `--release-candidate`, ANY defect in `xfail-registry.json` with `releaseBlocking === true && status !== 'fixed'` fails `summarize()`.
   */
  async test(name, fn, { xfailDefectId = null, xfailMatch = null, tags = [] } = {}) {
    const defect = xfailDefectId ? this.registry.byId.get(xfailDefectId) : null;
    const isActiveXfail = Boolean(defect && defect.status === 'xfail');
    const t0 = Date.now();
    try {
      const details = (await fn()) ?? {};
      const ms = Date.now() - t0;
      if (isActiveXfail) {
        const entry = {
          name,
          status: 'XPASS',
          xfailDefectId,
          ms,
          tags,
          error: `Defect ${xfailDefectId} unexpectedly PASSED — remove xfail in xfail-registry.json and promote to permanent green gate!`,
          details: this.redactor.redactObject(details),
        };
        this.results.push(entry);
        console.log(`  [XPASS!] ${name} (${ms}ms) — ${entry.error}`);
        return entry;
      }
      const entry = {
        name,
        status: 'PASS',
        ms,
        tags,
        details: this.redactor.redactObject(details),
      };
      this.results.push(entry);
      console.log(`  [PASS]  ${name} (${ms}ms)`);
      return entry;
    } catch (err) {
      const ms = Date.now() - t0;
      const errMsg = this.redactor.redact(err?.stack || err?.message || String(err));
      if (isActiveXfail) {
        if (this.releaseCandidate && defect.releaseBlocking) {
          const entry = {
            name,
            status: 'FAIL',
            xfailDefectId,
            ms,
            tags,
            error: `Release-blocking defect ${xfailDefectId} cannot remain xfail on a Release Candidate: ${errMsg}`,
          };
          this.results.push(entry);
          console.log(`  [FAIL]  ${name} (${ms}ms) — RELEASE-BLOCKING ${xfailDefectId}`);
          return entry;
        }
        const signatureOk = !xfailMatch
          ? false
          : xfailMatch instanceof RegExp
            ? xfailMatch.test(errMsg)
            : errMsg.includes(String(xfailMatch));
        if (!signatureOk) {
          const entry = {
            name,
            status: 'FAIL',
            xfailDefectId,
            ms,
            tags,
            error: `Unrelated failure under xfail ${xfailDefectId} (did not match expected defect signature ${String(xfailMatch)}): ${errMsg}`,
          };
          this.results.push(entry);
          console.log(`  [FAIL]  ${name} (${ms}ms) — UNEXPECTED ERROR under ${xfailDefectId}: ${errMsg.split('\n')[0]}`);
          return entry;
        }
        const entry = {
          name,
          status: 'XFAIL',
          xfailDefectId,
          ms,
          tags,
          error: errMsg.split('\n')[0],
        };
        this.results.push(entry);
        console.log(`  [XFAIL] ${name} (${ms}ms) — tracked ${xfailDefectId}: ${entry.error}`);
        return entry;
      }
      const entry = { name, status: 'FAIL', ms, tags, error: errMsg };
      this.results.push(entry);
      console.log(`  [FAIL]  ${name} (${ms}ms) — ${errMsg.split('\n')[0]}`);
      return entry;
    }
  }

  summarize() {
    const counts = { PASS: 0, XFAIL: 0, XPASS: 0, FAIL: 0 };
    for (const r of this.results) counts[r.status] = (counts[r.status] || 0) + 1;
    const totalMs = Date.now() - this.startedAt;
    const unresolvedReleaseBlockers = this.releaseCandidate
      ? Array.from(this.registry.byId.values())
          .filter((d) => d.releaseBlocking === true && d.status !== 'fixed')
          .map((d) => `${d.id} (status=${d.status})`)
      : [];
    const ok = counts.FAIL === 0 && counts.XPASS === 0 && unresolvedReleaseBlockers.length === 0;
    const ver = readAppVersionInfo();
    return {
      suite: this.suiteName,
      executedAt: new Date(this.startedAt).toISOString(),
      appVersion: ver.appVersion,
      gitBranch: ver.gitBranch,
      commitSha: ver.commitSha,
      releaseCandidate: this.releaseCandidate,
      ok,
      counts,
      unresolvedReleaseBlockers,
      ...(this.provenance ? { provenance: this.provenance } : {}),
      totalMs,
      results: this.results,
    };
  }

  writeReport(filenamePrefix = this.suiteName) {
    fs.mkdirSync(RUNS_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outPath = path.join(RUNS_DIR, `${stamp}_${filenamePrefix}.json`);
    const summary = this.summarize();
    const safeJson = this.redactor.redact(JSON.stringify(summary, null, 2));
    fs.writeFileSync(outPath, safeJson + '\n', 'utf8');
    return { outPath, summary };
  }
}

export function assert(cond, message) {
  if (!cond) throw new Error(`Assertion failed: ${message}`);
}
