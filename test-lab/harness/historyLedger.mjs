/**
 * Desk2D Test Lab — Version, Feature & CAD Corpus Test History Ledger.
 *
 * Automatically records EVERY test run into gitignored `test-lab/runs/history.jsonl`
 * (so normal test runs never dirty the git worktree or invalidate build provenance!),
 * and supports promoting verified milestones into git-tracked `test-lab/verified-history.jsonl`
 * plus auto-generating `docs/TEST_HISTORY.md`.
 *
 * Privacy-safe:
 *   - All entries pass through `SecretRedactor` before writing.
 *   - Local Dropbox CAD files are logged ONLY by anonymized corpus ID, format, CAD version,
 *     size, and SHA-256 prefix — NEVER by raw user Dropbox filesystem paths!
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SecretRedactor } from './browser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LAB_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(LAB_ROOT, '..');
export const RUNS_DIR = path.join(LAB_ROOT, 'runs');
export const LOCAL_HISTORY_PATH = path.join(RUNS_DIR, 'history.jsonl');
export const VERIFIED_HISTORY_PATH = path.join(LAB_ROOT, 'verified-history.jsonl');
export const TEST_HISTORY_MD_PATH = path.join(REPO_ROOT, 'docs', 'TEST_HISTORY.md');

const PRIVATE_PATH_PATTERNS = [
  /(?:^|[\s"'(\[=,:;])[A-Za-z]:[\\/]/,
  /(?:^|[\s"'(\[=,:;])\\\\[^\\\s]+\\/,
  /[\\/]Users[\\/][^\\/\s]+/i,
  /Dropbox[\\/]/i,
  /local-dropbox[\\/]/i,
];

/**
 * Privacy canary enforced at the tracked history ledger boundary (`verified-history.jsonl`).
 * Throws loudly if any string field contains a host drive path, UNC path, user directory, or private Dropbox path.
 */
export function assertNoPrivatePathLeak(obj, pathPrefix = 'entry') {
  if (obj === null || obj === undefined) return;
  if (typeof obj === 'string') {
    for (const rx of PRIVATE_PATH_PATTERNS) {
      if (rx.test(obj)) {
        throw new Error(
          `PRIVACY CANARY BLOCKED tracked history write at "${pathPrefix}": matched ${rx} in "${obj.slice(0, 120)}"`,
        );
      }
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      assertNoPrivatePathLeak(obj[i], `${pathPrefix}[${i}]`);
    }
    return;
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      assertNoPrivatePathLeak(v, `${pathPrefix}.${k}`);
    }
  }
}

/**
 * Sanitize one history entry for the git-tracked verified ledger:
 * - Private `local-dropbox` CAD file rows retain ONLY allowlisted structural fields & diagnostic codes
 *   (NEVER free-form CLI/UI error text that might echo a filename or host path!).
 * - Runs the privacy canary across the entire sanitized record before returning.
 */
export function sanitizeForVerifiedHistory(entry) {
  const cadFiles = Array.isArray(entry.cadFiles)
    ? entry.cadFiles.map((cf) => {
        const isPrivate =
          cf?.source === 'local-dropbox' ||
          String(cf?.id || '').startsWith('dbx-') ||
          String(cf?.id || '').startsWith('local-');
        if (!isPrivate) return cf;
        return {
          id: cf.id,
          source: 'local-dropbox',
          corpusRole: cf.corpusRole || null,
          format: cf.format || null,
          cadVersion: cf.cadVersion || null,
          wave: cf.wave ?? null,
          status: cf.status || null,
          entities: cf.entities ?? null,
          paperEntities: cf.paperEntities ?? null,
          totalEntities: cf.totalEntities ?? null,
          cliOk: cf.cliOk ?? null,
          uiOk: cf.uiOk ?? null,
          exportOk: cf.exportOk ?? null,
          diagnosticCode: cf.diagnosticCode || (cf.knownDefect ? `XFAIL:${cf.knownDefect}` : cf.status === 'PASS' ? 'OK' : 'ERROR'),
          knownDefect: cf.knownDefect || null,
        };
      })
    : [];
  const sanitized = {
    ...entry,
    cadFiles,
  };
  assertVerifiedRowCleanOnDisk(sanitized, 'sanitized-verified-entry');
  return sanitized;
}

export const PRIVATE_CADFILE_ALLOWLIST_KEYS = new Set([
  'id',
  'source',
  'corpusRole',
  'format',
  'cadVersion',
  'wave',
  'status',
  'entities',
  'paperEntities',
  'totalEntities',
  'cliOk',
  'uiOk',
  'exportOk',
  'diagnosticCode',
  'knownDefect',
]);

const VALID_CORPUS_ROLES = new Set(['core-corpus', 'regression-bug', 'edge-case', 'feature-donor', 'discard-duplicate']);
const VALID_STATUSES = new Set(['PASS', 'XFAIL', 'XPASS', 'FAIL']);
const VALID_CAD_FORMATS = new Set(['dwg', 'dxf', 'dwt', 'f2d', 'svg', 'pdf']);
const VALID_CAD_VERSION_RE =
  /^(?:AC10(?:0[2-9]|1[0-9]|2[0-9]|3[0-9])|BINARY_DXF|EMPTY_0B|NO_HEADER_SECTION|HEADER_NO_ACADVER|DGN_V[78]_MISNAMED_DXF|DWG_MISNAMED_DXF:AC10\d\d|DWG_DWT:AC10\d\d|F2D_V\d+|PDF_\d+_\d+|SVG_1_1|UNKNOWN)$/;
const PRIVATE_ID_RE = /^(?:dbx|local)-[a-z0-9_-]{2,64}$/i;
const KNOWN_DIAGNOSTIC_CATEGORIES = [
  'OK',
  'ERROR',
  'cli_timeout_or_exec',
  'cli_crash_signal',
  'cli_crash_or_exception',
  'cli_parse_error',
  'cli_invalid_summary',
  'cli_bad_json',
  'cli_oracle_mismatch',
  'ui_import_timeout',
  'ui_page_error',
  'ui_console_error',
  'ui_import_rejected',
  'ui_nan_geometry',
  'ui_zero_entities',
  'ui_entity_count_mismatch',
  'ui_entity_count_low',
  'ui_unexpected_skipped_non2d',
  'ui_missing_skipped_non2d',
  'ui_missing_expected_warning',
  'ui_missing_expected_insert',
  'ui_insert_position_mismatch',
  'ui_nonfinite_camera',
  'ui_dxf_export_missing',
  'ui_post_action_error',
  'ui_exception',
  'expected_reject_but_succeeded',
  'expected_reject_error_mismatch',
  'xpass_promote_defect',
  'xfail_missing_match_regex',
  'xfail_error_mismatch',
];
const BUILTIN_UPSTREAM_DEFECT_IDS = ['UPSTREAM-LIBREDWG-AC1021'];

function loadRegisteredDefectIds() {
  const ids = new Set(BUILTIN_UPSTREAM_DEFECT_IDS);
  const regPath = path.join(LAB_ROOT, 'xfail-registry.json');
  if (fs.existsSync(regPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(regPath, 'utf8'));
      for (const d of raw.defects || []) {
        if (typeof d?.id === 'string' && d.id.trim()) ids.add(d.id.trim());
      }
    } catch {
      // keep built-in IDs if registry unreadable
    }
  }
  return ids;
}

function getValidDiagnosticCodes(validDefects) {
  const codes = new Set(KNOWN_DIAGNOSTIC_CATEGORIES);
  for (const d of validDefects) {
    codes.add(d);
    codes.add(`XFAIL:${d}`);
  }
  return codes;
}

function isNullOrNonNegInt(v) {
  return v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0);
}

function isNullOrBool(v) {
  return v === null || typeof v === 'boolean';
}

/**
 * Strict structural + scalar-type + closed-enum validation for a single private `local-dropbox`
 * `cadFiles` row. Rejects nested objects/arrays, extra keys, unregistered defect/diagnostic IDs,
 * unknown formats/versions, and bare filenames or paths hidden inside allowlisted fields.
 */
export function validatePrivateCadFileEntry(cf, label = 'cadFile') {
  if (!cf || typeof cf !== 'object' || Array.isArray(cf)) {
    throw new Error(`PRIVACY VERIFIER BLOCKED ${label}: private cadFile must be a plain object.`);
  }
  for (const k of Object.keys(cf)) {
    if (!PRIVATE_CADFILE_ALLOWLIST_KEYS.has(k)) {
      throw new Error(`PRIVACY VERIFIER BLOCKED ${label}: non-allowlisted key "${k}" stored on disk.`);
    }
    const v = cf[k];
    if (v !== null && typeof v === 'object') {
      throw new Error(`PRIVACY VERIFIER BLOCKED ${label}.${k}: nested object/array forbidden on private cadFile.`);
    }
  }
  if (typeof cf.id !== 'string' || !PRIVATE_ID_RE.test(cf.id)) {
    throw new Error(`PRIVACY VERIFIER BLOCKED ${label}.id: invalid anonymized private id "${String(cf.id)}".`);
  }
  if (cf.source !== 'local-dropbox') {
    throw new Error(`PRIVACY VERIFIER BLOCKED ${label}.source: expected "local-dropbox", got ${JSON.stringify(cf.source)}.`);
  }
  if (cf.corpusRole !== null && (typeof cf.corpusRole !== 'string' || !VALID_CORPUS_ROLES.has(cf.corpusRole))) {
    throw new Error(`PRIVACY VERIFIER BLOCKED ${label}.corpusRole: invalid value ${JSON.stringify(cf.corpusRole)}.`);
  }
  if (cf.format !== null && (typeof cf.format !== 'string' || !VALID_CAD_FORMATS.has(cf.format))) {
    throw new Error(`PRIVACY VERIFIER BLOCKED ${label}.format: unknown CAD format ${JSON.stringify(cf.format)}.`);
  }
  if (cf.cadVersion !== null && (typeof cf.cadVersion !== 'string' || !VALID_CAD_VERSION_RE.test(cf.cadVersion))) {
    throw new Error(`PRIVACY VERIFIER BLOCKED ${label}.cadVersion: unrecognized CAD version ${JSON.stringify(cf.cadVersion)}.`);
  }
  if (!isNullOrNonNegInt(cf.wave)) {
    throw new Error(`PRIVACY VERIFIER BLOCKED ${label}.wave: expected null or non-negative integer.`);
  }
  if (typeof cf.status !== 'string' || !VALID_STATUSES.has(cf.status)) {
    throw new Error(`PRIVACY VERIFIER BLOCKED ${label}.status: invalid status ${JSON.stringify(cf.status)}.`);
  }
  for (const numKey of ['entities', 'paperEntities', 'totalEntities']) {
    if (!isNullOrNonNegInt(cf[numKey])) {
      throw new Error(`PRIVACY VERIFIER BLOCKED ${label}.${numKey}: expected null or non-negative integer.`);
    }
  }
  for (const boolKey of ['cliOk', 'uiOk', 'exportOk']) {
    if (!isNullOrBool(cf[boolKey])) {
      throw new Error(`PRIVACY VERIFIER BLOCKED ${label}.${boolKey}: expected null or boolean.`);
    }
  }
  const validDefects = loadRegisteredDefectIds();
  const validDiagCodes = getValidDiagnosticCodes(validDefects);
  if (typeof cf.diagnosticCode !== 'string' || !validDiagCodes.has(cf.diagnosticCode)) {
    throw new Error(
      `PRIVACY VERIFIER BLOCKED ${label}.diagnosticCode: unregistered diagnostic code ${JSON.stringify(cf.diagnosticCode)}.`,
    );
  }
  if (cf.knownDefect !== null && (typeof cf.knownDefect !== 'string' || !validDefects.has(cf.knownDefect))) {
    throw new Error(
      `PRIVACY VERIFIER BLOCKED ${label}.knownDefect: unregistered defect id ${JSON.stringify(cf.knownDefect)}.`,
    );
  }
}

/**
 * Verify a raw on-disk verified-ledger row WITHOUT stripping fields first:
 * 1. Runs `assertNoPrivatePathLeak` across the entire unmodified row.
 * 2. Enforces strict allowlisted keys, scalar types, and regex formats on every private `local-dropbox` entry.
 */
export function assertVerifiedRowCleanOnDisk(row, label = 'verified-row') {
  assertNoPrivatePathLeak(row, label);
  if (Array.isArray(row?.cadFiles)) {
    for (let i = 0; i < row.cadFiles.length; i++) {
      const cf = row.cadFiles[i];
      const isPrivate =
        cf?.source === 'local-dropbox' ||
        String(cf?.id || '').startsWith('dbx-') ||
        String(cf?.id || '').startsWith('local-');
      if (!isPrivate) continue;
      validatePrivateCadFileEntry(cf, `${label}.cadFiles[${i}]`);
    }
  }
}

const HEX64_RE = /^[0-9a-f]{64}$/i;
const HEX16_RE = /^[0-9a-f]{16}$/i;

function sha256FileIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

function reportMatchesHistoryKind(kind, report) {
  if (!report || typeof report !== 'object') return false;
  switch (kind) {
    case 'tier0':
      return report.tier === 0 && Array.isArray(report.suites);
    case 'tier1':
      return report.tier === 1 && Array.isArray(report.suites);
    case 'mutants':
      return (
        typeof report.killed === 'number' &&
        typeof report.total === 'number' &&
        Array.isArray(report.results) &&
        report.results.some((r) => String(r?.id || '').startsWith('M'))
      );
    case 'cad_corpus':
      return report.suite === '05-cad-corpus' && Array.isArray(report.results);
    case 'suite06_features':
      return report.suite === '06-deep-features-e2e' && Array.isArray(report.results);
    case 'suite07_ui_ux':
      return report.suite === '07-ui-ux-experience-e2e' && Array.isArray(report.results);
    case 'suite08_workflows':
      return report.suite === '08-cad-workflows-e2e' && Array.isArray(report.results);
    case 'luna_pilot':
      return Boolean(report.missions?.mode2A && report.missions?.mode2B && report.missions?.mode2C);
    default:
      return false;
  }
}

/**
 * Strict fail-closed publication evidence check for `verified-history.jsonl`.
 * Cryptographically AND semantically binds the row's `schemaVersion`, `kind`, `ok`, `releaseCandidate`,
 * `worktreeFingerprint`, `worktreeMatchesBuild`, `buildManifestSha256`, and `reportSha256` against the
 * actual parsed on-disk report JSON and (when `requireLiveManifestMatch` is set) the live build manifest.
 */
export function assertVerifiedEntryEvidence(
  entry,
  {
    runsDir = RUNS_DIR,
    manifestPath = path.join(LAB_ROOT, '.builds', 'manifest.json'),
    reportPath = null,
    requireLiveManifestMatch = false,
  } = {},
) {
  if (!entry || typeof entry !== 'object') {
    throw new Error('Verified history entry must be a non-null object.');
  }
  if (entry.schemaVersion !== 2) {
    throw new Error(
      `Refusing entry with unsupported schemaVersion for verified history (kind=${entry.kind}, schemaVersion=${JSON.stringify(entry.schemaVersion)}, expected 2).`,
    );
  }
  if (entry.ok !== true) {
    throw new Error(`Refusing non-passing entry for verified history (kind=${entry.kind}, ok=${JSON.stringify(entry.ok)}).`);
  }
  if (entry.worktreeMatchesBuild !== true) {
    throw new Error(
      `Refusing stale/unverified build entry for verified history (kind=${entry.kind}, worktreeMatchesBuild=${JSON.stringify(entry.worktreeMatchesBuild)}).`,
    );
  }
  if (typeof entry.worktreeFingerprint !== 'string' || !HEX16_RE.test(entry.worktreeFingerprint)) {
    throw new Error(
      `Refusing entry with invalid 16-hex worktreeFingerprint (kind=${entry.kind}, got=${JSON.stringify(entry.worktreeFingerprint)}).`,
    );
  }
  if (typeof entry.buildManifestSha256 !== 'string' || !HEX64_RE.test(entry.buildManifestSha256)) {
    throw new Error(
      `Refusing entry missing valid 64-hex buildManifestSha256 (kind=${entry.kind}, got=${JSON.stringify(entry.buildManifestSha256)}).`,
    );
  }
  if (typeof entry.reportFile !== 'string' || entry.reportFile.trim().length === 0) {
    throw new Error(`Refusing entry missing reportFile (kind=${entry.kind}).`);
  }
  const safeName = path.basename(entry.reportFile);
  if (safeName !== entry.reportFile && !path.isAbsolute(entry.reportFile)) {
    throw new Error(`Refusing entry with unsafe relative reportFile "${entry.reportFile}" (kind=${entry.kind}).`);
  }
  const resolvedReportPath = reportPath
    ? path.resolve(reportPath)
    : path.isAbsolute(entry.reportFile)
      ? entry.reportFile
      : path.join(runsDir, safeName);
  if (!fs.existsSync(resolvedReportPath)) {
    throw new Error(
      `Refusing entry whose reportFile does not exist on disk (kind=${entry.kind}, path=${resolvedReportPath}).`,
    );
  }
  if (typeof entry.reportSha256 !== 'string' || !HEX64_RE.test(entry.reportSha256)) {
    throw new Error(
      `Refusing entry missing valid 64-hex reportSha256 (kind=${entry.kind}, got=${JSON.stringify(entry.reportSha256)}).`,
    );
  }
  const actualReportSha = sha256FileIfExists(resolvedReportPath);
  if (actualReportSha !== entry.reportSha256) {
    throw new Error(
      `Refusing entry with reportSha256 mismatch (kind=${entry.kind}, expected=${entry.reportSha256}, actual=${actualReportSha}).`,
    );
  }

  // Semantically bind row fields against the parsed on-disk report JSON!
  let report;
  try {
    report = JSON.parse(fs.readFileSync(resolvedReportPath, 'utf8'));
  } catch (err) {
    throw new Error(`Refusing entry with unreadable JSON report "${resolvedReportPath}": ${err.message}`);
  }
  if (report.ok !== true) {
    throw new Error(`Refusing entry whose on-disk report is not passing (kind=${entry.kind}, report.ok=${JSON.stringify(report.ok)}).`);
  }
  if (!reportMatchesHistoryKind(entry.kind, report)) {
    throw new Error(
      `Refusing entry whose kind="${entry.kind}" does not match on-disk report "${path.basename(resolvedReportPath)}" (suite=${report.suite ?? 'none'}, tier=${report.tier ?? 'none'}).`,
    );
  }
  const prov = report.provenance;
  if (!prov || typeof prov !== 'object') {
    throw new Error(`Refusing entry whose on-disk report lacks a provenance block (kind=${entry.kind}).`);
  }
  if (prov.worktreeMatchesBuild !== true) {
    throw new Error(
      `Refusing entry whose on-disk report provenance is stale (kind=${entry.kind}, report.provenance.worktreeMatchesBuild=${JSON.stringify(prov.worktreeMatchesBuild)}).`,
    );
  }
  if (prov.liveWorktreeFingerprint !== entry.worktreeFingerprint || prov.buildWorktreeFingerprint !== entry.worktreeFingerprint) {
    throw new Error(
      `Refusing entry whose worktreeFingerprint (${entry.worktreeFingerprint}) contradicts report provenance (live=${prov.liveWorktreeFingerprint}, build=${prov.buildWorktreeFingerprint}).`,
    );
  }
  if (prov.buildManifestSha256 !== entry.buildManifestSha256) {
    throw new Error(
      `Refusing entry whose buildManifestSha256 (${entry.buildManifestSha256.slice(0, 12)}) contradicts report provenance (${String(prov.buildManifestSha256 || '').slice(0, 12)}).`,
    );
  }
  if (typeof prov.commitSha !== 'string' || prov.commitSha.length < 7) {
    throw new Error(`Refusing entry whose on-disk report lacks provenance.commitSha (kind=${entry.kind}).`);
  }
  if (entry.commitSha !== prov.commitSha || entry.commitShort !== prov.commitSha.slice(0, 7)) {
    throw new Error(
      `Refusing entry whose commit (${entry.commitSha}/${entry.commitShort}) contradicts report provenance (${prov.commitSha}).`,
    );
  }
  const expectedAppVer = report.appVersion || prov.appVersion;
  const expectedBranch = report.gitBranch || prov.gitBranch;
  if (expectedAppVer && entry.appVersion !== expectedAppVer) {
    throw new Error(`Refusing entry whose appVersion (${entry.appVersion}) contradicts report (${expectedAppVer}).`);
  }
  if (expectedBranch && entry.gitBranch !== expectedBranch) {
    throw new Error(`Refusing entry whose gitBranch (${entry.gitBranch}) contradicts report (${expectedBranch}).`);
  }
  if (typeof report.releaseCandidate !== 'boolean') {
    throw new Error(`Refusing entry whose on-disk report lacks explicit boolean releaseCandidate (kind=${entry.kind}).`);
  }
  if (entry.releaseCandidate !== report.releaseCandidate) {
    throw new Error(
      `Refusing entry whose releaseCandidate (${entry.releaseCandidate}) contradicts report (${report.releaseCandidate}).`,
    );
  }

  // Bind published `counts`, `features`, and `cadFiles` 1-to-1 against the verified on-disk report!
  const assertExactCounts = (actual, expected, ctx) => {
    if (expected === null) {
      if (actual !== null && actual !== undefined) {
        throw new Error(`Refusing entry with unexpected non-null counts for ${ctx}.`);
      }
      return;
    }
    if (!actual || typeof actual !== 'object') {
      throw new Error(`Refusing entry missing counts for ${ctx}.`);
    }
    const aKeys = Object.keys(actual).sort();
    const eKeys = Object.keys(expected).sort();
    if (aKeys.length !== eKeys.length || aKeys.some((k, i) => k !== eKeys[i] || actual[k] !== expected[k])) {
      throw new Error(
        `Refusing entry whose counts ${JSON.stringify(actual)} contradict report counts ${JSON.stringify(expected)} (${ctx}).`,
      );
    }
  };
  const assertExactIdStatusList = (actualList, expectedList, label) => {
    const act = Array.isArray(actualList) ? actualList : [];
    if (act.length !== expectedList.length) {
      throw new Error(
        `Refusing entry whose ${label} length (${act.length}) contradicts report (${expectedList.length}) (kind=${entry.kind}).`,
      );
    }
    for (let i = 0; i < expectedList.length; i++) {
      if (act[i]?.id !== expectedList[i].id || act[i]?.status !== expectedList[i].status) {
        throw new Error(
          `Refusing entry whose ${label}[${i}] (${act[i]?.id}:${act[i]?.status}) contradicts report (${expectedList[i].id}:${expectedList[i].status}).`,
        );
      }
    }
  };

  if (entry.kind === 'tier0' || entry.kind === 'tier1') {
    const derivedCounts = { PASS: 0, XFAIL: 0, XPASS: 0, FAIL: 0 };
    for (const s of report.suites || []) {
      for (const k of Object.keys(derivedCounts)) derivedCounts[k] += Number(s.counts?.[k] || 0);
    }
    assertExactCounts(entry.counts, derivedCounts, entry.kind);
    if (!Array.isArray(report.features)) {
      throw new Error(`Refusing ${entry.kind} entry whose report lacks per-feature results list.`);
    }
    assertExactIdStatusList(
      entry.features,
      report.features.map((f) => ({ id: f.id, status: f.status })),
      'features',
    );
    assertExactIdStatusList(entry.cadFiles, [], 'cadFiles');
  } else if (entry.kind === 'mutants') {
    assertExactCounts(
      entry.counts,
      {
        KILLED: report.killed,
        TOTAL: report.total,
        INVALID: report.invalidKills,
        FALSE_ANOM: report.baselineFalseAnomalies,
      },
      'mutants',
    );
    assertExactIdStatusList(
      entry.features,
      (report.results || []).map((r) => ({
        id: `mutant:${r.id}`,
        status: r.baseOk && r.killed && !r.invalidKill ? 'PASS' : 'FAIL',
      })),
      'features',
    );
    assertExactIdStatusList(entry.cadFiles, [], 'cadFiles');
  } else if (entry.kind === 'cad_corpus') {
    assertExactCounts(entry.counts, report.counts, 'cad_corpus');
    assertExactIdStatusList(entry.features, [], 'features');
    const actCad = Array.isArray(entry.cadFiles) ? entry.cadFiles : [];
    const repCad = Array.isArray(report.results) ? report.results : [];
    if (actCad.length !== repCad.length) {
      throw new Error(
        `Refusing cad_corpus entry whose cadFiles length (${actCad.length}) contradicts report (${repCad.length}).`,
      );
    }
    for (let i = 0; i < repCad.length; i++) {
      const a = actCad[i];
      const r = repCad[i];
      const expected = {
        id: r.id,
        status: r.status,
        source: r.source,
        corpusRole: r.corpusRole || null,
        format: r.format || null,
        cadVersion: r.cadVersion || null,
        wave: r.wave ?? null,
        entities: r.entities ?? null,
        paperEntities: r.paperEntities ?? null,
        totalEntities: r.totalEntities ?? null,
        cliOk: r.cliOk ?? null,
        uiOk: r.uiOk ?? null,
        exportOk: r.exportOk ?? null,
        knownDefect: r.knownDefect || null,
        diagnosticCode: r.category || (r.status === 'PASS' ? 'OK' : 'ERROR'),
      };
      for (const [field, expVal] of Object.entries(expected)) {
        if (a?.[field] !== expVal) {
          throw new Error(
            `Refusing cad_corpus entry whose cadFiles[${i}].${field} (${JSON.stringify(a?.[field])}) contradicts report (${JSON.stringify(expVal)}) for "${r.id}".`,
          );
        }
      }
    }
  } else if (entry.kind === 'suite06_features' || entry.kind === 'suite07_ui_ux') {
    const prefix = entry.kind === 'suite06_features' ? '06' : '07';
    assertExactCounts(entry.counts, report.counts, entry.kind);
    assertExactIdStatusList(
      entry.features,
      (report.results || []).map((r) => ({
        id: `${prefix}:${String(r.name || '').split(' ')[0]}`,
        status: r.status,
      })),
      'features',
    );
    assertExactIdStatusList(entry.cadFiles, [], 'cadFiles');
  } else if (entry.kind === 'luna_pilot') {
    assertExactCounts(entry.counts, null, 'luna_pilot');
    const m2a = report.missions?.mode2A;
    const m2b = report.missions?.mode2B;
    const m2c = report.missions?.mode2C;
    const expectedLuna = [
      { id: 'luna:mode2A', status: m2a?.oracleOk && m2a?.replayPasses === 3 ? 'PASS' : 'FAIL' },
      { id: 'luna:mode2B', status: m2b?.oracleOk && m2b?.replayPasses === 3 ? 'PASS' : 'FAIL' },
      { id: 'luna:mode2C', status: m2c?.oracleOk && m2c?.replayPasses === 3 ? 'PASS' : 'FAIL' },
      { id: 'luna:canaryM08', status: report.canaryCheck?.ok ? 'PASS' : 'FAIL' },
    ];
    assertExactIdStatusList(entry.features, expectedLuna, 'features');
    assertExactIdStatusList(entry.cadFiles, [], 'cadFiles');
  }

  if (requireLiveManifestMatch) {
    const liveManifestSha = sha256FileIfExists(manifestPath);
    if (!liveManifestSha) {
      throw new Error(`Refusing verified history write: build manifest missing at ${manifestPath}.`);
    }
    if (liveManifestSha !== entry.buildManifestSha256) {
      throw new Error(
        `Refusing entry whose buildManifestSha256 (${entry.buildManifestSha256.slice(0, 12)}) does not match live build manifest (${liveManifestSha.slice(0, 12)}).`,
      );
    }
    const liveManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (liveManifest.worktreeFingerprint !== entry.worktreeFingerprint) {
      throw new Error(
        `Refusing entry whose worktreeFingerprint (${entry.worktreeFingerprint}) contradicts live build manifest (${liveManifest.worktreeFingerprint}).`,
      );
    }
  }
  return { ok: true, reportPath: resolvedReportPath };
}

export function readAppVersionInfo() {
  let appVersion = 'unknown';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    if (pkg?.version) appVersion = String(pkg.version);
  } catch {
    // ignore
  }
  const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const commitSha = sha.status === 0 ? sha.stdout.trim() : 'unknown';
  const br = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const gitBranch = br.status === 0 ? br.stdout.trim() : 'unknown';
  return {
    appVersion,
    gitBranch,
    commitSha,
    commitShort: commitSha.slice(0, 7),
  };
}

/**
 * Append one structured history record to `test-lab/runs/history.jsonl` (and optionally to
 * git-tracked `test-lab/verified-history.jsonl` when `recordVerified === true`).
 */
export function appendHistoryEntry(entry, { recordVerified = false, redactor = new SecretRedactor() } = {}) {
  const ver = readAppVersionInfo();
  const rawReportPath =
    typeof entry.reportFile === 'string' && entry.reportFile.trim().length > 0
      ? path.isAbsolute(entry.reportFile)
        ? entry.reportFile
        : path.join(RUNS_DIR, path.basename(entry.reportFile))
      : null;
  const reportSha256 =
    typeof entry.reportSha256 === 'string' && HEX64_RE.test(entry.reportSha256)
      ? entry.reportSha256
      : sha256FileIfExists(rawReportPath);
  let buildManifestSha256 =
    typeof entry.buildManifestSha256 === 'string' && HEX64_RE.test(entry.buildManifestSha256)
      ? entry.buildManifestSha256
      : null;
  if (!buildManifestSha256) {
    buildManifestSha256 = sha256FileIfExists(path.join(LAB_ROOT, '.builds', 'manifest.json'));
  }
  const normalized = redactor.redactObject({
    schemaVersion: 2,
    executedAt: entry.executedAt || new Date().toISOString(),
    kind: entry.kind || 'unknown',
    appVersion: entry.appVersion || ver.appVersion,
    gitBranch: entry.gitBranch || ver.gitBranch,
    commitSha: entry.commitSha || ver.commitSha,
    commitShort: (entry.commitSha || ver.commitSha).slice(0, 7),
    gitDirty: entry.gitDirty === true,
    worktreeFingerprint: entry.worktreeFingerprint || null,
    worktreeMatchesBuild: typeof entry.worktreeMatchesBuild === 'boolean' ? entry.worktreeMatchesBuild : null,
    buildManifestSha256,
    reportSha256,
    releaseCandidate: entry.releaseCandidate === true,
    ok: entry.ok === true,
    durationMs: Number(entry.durationMs || 0),
    counts: entry.counts || null,
    reportFile: rawReportPath ? path.basename(rawReportPath) : null,
    summaryNote: entry.summaryNote || null,
    features: Array.isArray(entry.features) ? entry.features : [],
    cadFiles: Array.isArray(entry.cadFiles) ? entry.cadFiles : [],
  });

  const line = JSON.stringify(normalized) + '\n';
  fs.mkdirSync(RUNS_DIR, { recursive: true });
  fs.appendFileSync(LOCAL_HISTORY_PATH, line, 'utf8');

  if (recordVerified) {
    assertVerifiedEntryEvidence(normalized, {
      reportPath: rawReportPath,
      requireLiveManifestMatch: true,
    });
    const verifiedSafe = sanitizeForVerifiedHistory(normalized);
    fs.appendFileSync(VERIFIED_HISTORY_PATH, JSON.stringify(verifiedSafe) + '\n', 'utf8');
  }
  return normalized;
}

export function readHistoryLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      // skip corrupted line in lenient query mode
    }
  }
  return out;
}

/**
 * Strict JSONL parser used by `--verify-ledger`: throws with exact 1-based line number
 * on ANY malformed JSON line so corrupted ledger entries can never silently escape verification.
 */
export function readHistoryLinesStrict(filePath, { requireExists = true, requireNonEmpty = true } = {}) {
  if (!fs.existsSync(filePath)) {
    if (requireExists) {
      throw new Error(`Verified history ledger file not found: ${filePath}`);
    }
    return [];
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const out = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch (err) {
      throw new Error(`Malformed JSONL at ${filePath}:${idx + 1}: ${err.message}`);
    }
  }
  if (requireNonEmpty && out.length === 0) {
    throw new Error(`Verified history ledger is empty (0 rows): ${filePath}`);
  }
  return out;
}

/**
 * Load merged history (verified committed entries + local runs, deduplicated by executedAt+kind+reportFile).
 */
export function loadMergedHistory({ verifiedOnly = false } = {}) {
  const verified = readHistoryLines(VERIFIED_HISTORY_PATH);
  if (verifiedOnly) return verified;
  const local = readHistoryLines(LOCAL_HISTORY_PATH);
  const seen = new Set();
  const merged = [];
  for (const e of [...verified, ...local]) {
    const key = `${e.executedAt}|${e.kind}|${e.reportFile || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(e);
  }
  return merged.sort((a, b) => String(a.executedAt).localeCompare(String(b.executedAt)));
}

/**
 * Compute latest verification status per feature/test and per CAD format/version.
 */
export function aggregateHistory(entries) {
  const latestByFeature = new Map();
  const latestByCadVersion = new Map();
  const latestByCadFile = new Map();
  const recentFailures = [];

  for (const run of entries) {
    for (const f of run.features || []) {
      const prev = latestByFeature.get(f.id);
      const lastPassAt = f.status === 'PASS' ? run.executedAt : prev?.lastPassAt || null;
      const lastPassVersion = f.status === 'PASS' ? run.appVersion : prev?.lastPassVersion || null;
      const lastPassCommit = f.status === 'PASS' ? run.commitShort : prev?.lastPassCommit || null;
      latestByFeature.set(f.id, {
        id: f.id,
        name: f.name,
        area: f.area || run.kind,
        status: f.status,
        ms: f.ms ?? null,
        executedAt: run.executedAt,
        appVersion: run.appVersion,
        commitShort: run.commitShort,
        xfailDefectId: f.xfailDefectId || null,
        error: f.error || null,
        lastPassAt,
        lastPassVersion,
        lastPassCommit,
      });
      if (f.status === 'FAIL' || f.status === 'XFAIL') {
        recentFailures.push({
          executedAt: run.executedAt,
          appVersion: run.appVersion,
          commitShort: run.commitShort,
          kind: run.kind,
          id: f.id,
          name: f.name,
          status: f.status,
          xfailDefectId: f.xfailDefectId || null,
          error: f.error || '',
        });
      }
    }

    for (const cf of run.cadFiles || []) {
      const verKey = `${String(cf.format || '?').toUpperCase()}:${cf.cadVersion || 'UNKNOWN'}`;
      latestByCadFile.set(cf.id, {
        ...cf,
        executedAt: run.executedAt,
        appVersion: run.appVersion,
        commitShort: run.commitShort,
      });
      if (!latestByCadVersion.has(verKey)) {
        latestByCadVersion.set(verKey, {
          format: String(cf.format || '?').toUpperCase(),
          cadVersion: cf.cadVersion || 'UNKNOWN',
          total: 0,
          pass: 0,
          xfail: 0,
          fail: 0,
          lastTestedAt: run.executedAt,
          appVersion: run.appVersion,
          commitShort: run.commitShort,
        });
      }
    }
  }

  // Recompute CAD version aggregates strictly from the LATEST result of each distinct corpus file
  for (const agg of latestByCadVersion.values()) {
    agg.total = 0;
    agg.pass = 0;
    agg.xfail = 0;
    agg.fail = 0;
  }
  for (const cf of latestByCadFile.values()) {
    const verKey = `${String(cf.format || '?').toUpperCase()}:${cf.cadVersion || 'UNKNOWN'}`;
    const agg = latestByCadVersion.get(verKey);
    if (!agg) continue;
    agg.total++;
    if (cf.status === 'PASS') agg.pass++;
    else if (cf.status === 'XFAIL') agg.xfail++;
    else agg.fail++;
    if (String(cf.executedAt) >= String(agg.lastTestedAt)) {
      agg.lastTestedAt = cf.executedAt;
      agg.appVersion = cf.appVersion;
      agg.commitShort = cf.commitShort;
    }
  }

  return {
    latestByFeature: Array.from(latestByFeature.values()).sort((a, b) => a.id.localeCompare(b.id)),
    latestByCadVersion: Array.from(latestByCadVersion.values()).sort(
      (a, b) => a.format.localeCompare(b.format) || a.cadVersion.localeCompare(b.cadVersion),
    ),
    latestByCadFile: Array.from(latestByCadFile.values()).sort((a, b) => a.id.localeCompare(b.id)),
    recentFailures: recentFailures.slice(-30),
  };
}

/**
 * Render a concise, human-readable Markdown history report (`docs/TEST_HISTORY.md`).
 */
export function renderHistoryMarkdown(entries) {
  const agg = aggregateHistory(entries);
  const recentRuns = [...entries].slice(-20).reverse();
  const lines = [
    '# Desk2D Test Lab — Verified Version, Feature & CAD Corpus History',
    '',
    `> Auto-generated by \`test-lab/scripts/query-history.mjs --write-md\` at \`${new Date().toISOString()}\`.`,
    '> Tracks **when** and on **which Desk2D version + Git commit** every feature, suite, mutant gate, Luna mode, and CAD file version was verified.',
    '',
    '---',
    '',
    '## 1. Recent Test Runs',
    '',
    '| Timestamp (UTC) | Kind | App Version | Commit | Build Fresh | RC | Status | Provenance (Build / Report) | Counts / Note |',
    '|---|---|---|---|---|---|---|---|---|',
  ];

  for (const r of recentRuns) {
    const countsStr = r.counts
      ? Object.entries(r.counts)
          .map(([k, v]) => `${k}:${v}`)
          .join(' ')
      : r.summaryNote || '-';
    const freshStr =
      r.worktreeMatchesBuild === true ? 'MATCH' : r.worktreeMatchesBuild === false ? 'STALE' : '-';
    const hasDigests =
      Number(r.schemaVersion || 1) >= 2 &&
      typeof r.buildManifestSha256 === 'string' &&
      HEX64_RE.test(r.buildManifestSha256) &&
      typeof r.reportSha256 === 'string' &&
      HEX64_RE.test(r.reportSha256);
    const evidenceBadge = r.ok === true && r.worktreeMatchesBuild === true && hasDigests ? 'VERIFIED' : 'LEGACY/UNVERIFIED';
    const provStr = [
      evidenceBadge,
      r.worktreeFingerprint ? `fp:${String(r.worktreeFingerprint).slice(0, 8)}` : null,
      r.buildManifestSha256 ? `bm:${String(r.buildManifestSha256).slice(0, 8)}` : null,
      r.reportSha256 ? `rp:${String(r.reportSha256).slice(0, 8)}` : null,
    ]
      .filter(Boolean)
      .join(' ') || '-';
    lines.push(
      `| \`${r.executedAt}\` | \`${r.kind}\` | \`v${r.appVersion}\` | \`${r.commitShort}\`${r.gitDirty ? '*' : ''} | **${freshStr}** | ${r.releaseCandidate ? 'RC' : '-'} | **${r.ok ? 'PASS' : 'FAIL'}** | \`${provStr}\` | ${countsStr} |`,
    );
  }

  lines.push('', '---', '', '## 2. Latest Verification Status per Feature / Test Case', '');
  lines.push('| Feature / Test ID | Description | Latest Status | Tested On | Last Green Version |');
  lines.push('|---|---|---|---|---|');
  for (const f of agg.latestByFeature) {
    const statusLabel = f.xfailDefectId ? `${f.status} (${f.xfailDefectId})` : f.status;
    const lastGreen = f.lastPassVersion ? `\`v${f.lastPassVersion} @ ${f.lastPassCommit}\`` : '_not yet green_';
    const cleanName = String(f.name || '').replace(/\|/g, '/');
    lines.push(
      `| \`${f.id}\` | ${cleanName} | **${statusLabel}** | \`v${f.appVersion} @ ${f.commitShort}\` (${f.executedAt.slice(0, 10)}) | ${lastGreen} |`,
    );
  }

  lines.push('', '---', '', '## 3. CAD Corpus Format & Version Coverage', '');
  if (agg.latestByCadVersion.length === 0) {
    lines.push('_No CAD corpus waves recorded yet. Run `npm run test:lab:corpus` to populate._');
  } else {
    lines.push('| Format | CAD Version | Files Tested | PASS | XFAIL | FAIL | Last Verified |');
    lines.push('|---|---|---:|---:|---:|---:|---|');
    for (const cv of agg.latestByCadVersion) {
      lines.push(
        `| \`${cv.format}\` | \`${cv.cadVersion}\` | ${cv.total} | ${cv.pass} | ${cv.xfail} | ${cv.fail} | \`v${cv.appVersion} @ ${cv.commitShort}\` (${cv.lastTestedAt.slice(0, 10)}) |`,
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}
