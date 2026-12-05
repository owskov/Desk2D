#!/usr/bin/env node
/**
 * Zero-dependency secret & public-repo hygiene scanner for Desk2D.
 * Usage:
 *   node scripts/check-secrets.mjs           # Scan all git-tracked + untracked non-ignored files
 *   node scripts/check-secrets.mjs --staged  # Scan staged files (used by .githooks/pre-commit)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAGED_ONLY = process.argv.includes('--staged');

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.mp4', '.webm', '.wav', '.mp3',
  '.wasm', '.zip', '.gz', '.tgz', '.tar', '.7z', '.woff', '.woff2', '.ttf', '.otf',
  '.pdf', '.dwg', '.exe', '.msi', '.dll',
]);

const FORBIDDEN_FILE_PATTERNS = [
  { re: /(^|\/)\.env(\..+)?$/i, allow: /(^|\/)\.env\.example$/i, label: 'Environment secret file (.env)' },
  { re: /(^|\/)\.dev\.vars(\..+)?$/i, label: 'Cloudflare Wrangler local secret file (.dev.vars)' },
  { re: /\.(pem|key|pfx|p12)$/i, label: 'Private key / certificate file' },
  { re: /(^|\/)test-lab\/corpus\/local-dropbox(\/|$)/i, label: 'Private local Dropbox CAD corpus' },
  { re: /(^|\/)test-lab\/corpus\/local-manifest\.json$/i, label: 'Private local corpus manifest' },
  { re: /(^|\/)private(\/|$)/i, label: 'Owner-only private directory (private/)' },
  { re: /(^|\/)docs\/youtube-video-suite(\/|$)/i, label: 'Owner-only video suite (keep strictly inside private/)' },
];

const SECRET_RULES = [
  { name: 'OpenAI API key', re: /\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{24,}\b/g },
  { name: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: 'GitHub fine-grained PAT', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: 'AWS access key ID', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z\-_]{35}\b/g },
  { name: 'Slack token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
  { name: 'Resend API key', re: /\bre_[A-Za-z0-9_]{20,}\b/g },
  { name: 'Private key block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g },
  {
    name: 'Hardcoded secret assignment',
    re: /\b(?:OPENAI_API_KEY|CLOUDFLARE_API_TOKEN|GITHUB_TOKEN|RESEND_API_KEY|FEEDBACK_WEBHOOK_URL)\s*[:=]\s*["']([^"'\s]{16,})["']/g,
  },
];

const PLACEHOLDER_RE = /(your[-_]?|example|placeholder|dummy|fake|test[-_]?token|super-secret|testlab-session-only|xxxx|0000|<[^>]+>|\$\{)/i;

const PERSONAL_PATH_ALLOWLIST = new Set([
  'AGENTS.md',
  'scripts/check-secrets.mjs',
  'test-lab/harness/historyLedger.mjs',
]);

const isUpstreamPublicCorpus = (rel) => rel.startsWith('test-lab/corpus/public/');

const PERSONAL_PATH_RE = /(?:[A-Z]:[\\/]+Users[\\/]+[A-Za-z0-9._-]+[\\/]|[A-Z]:[\\/]+Dev[\\/]+OleDev\b|D:[\\/]+Dropbox\b)/g;

function listFiles() {
  const args = STAGED_ONLY
    ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']
    : ['ls-files', '--cached', '--others', '--exclude-standard', '-z'];
  const out = execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  return out
    .split('\0')
    .map((s) => s.replace(/\\/g, '/').trim())
    .filter(Boolean);
}

function readContent(relPath) {
  if (STAGED_ONLY) {
    return execFileSync('git', ['show', `:${relPath}`], { cwd: ROOT, maxBuffer: 20 * 1024 * 1024 });
  }
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  return fs.readFileSync(abs);
}

const files = listFiles();
const findings = [];

for (const rel of files) {
  for (const rule of FORBIDDEN_FILE_PATTERNS) {
    if (rule.re.test(rel) && !(rule.allow && rule.allow.test(rel))) {
      findings.push(`${rel}: forbidden file (${rule.label})`);
    }
  }

  const ext = path.extname(rel).toLowerCase();
  if (BINARY_EXTS.has(ext)) continue;

  const buf = readContent(rel);
  if (!buf || buf.length === 0) continue;
  // Skip binary buffers containing NUL bytes
  if (buf.subarray(0, 4096).includes(0)) continue;

  const text = buf.toString('utf8');
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of SECRET_RULES) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(line)) !== null) {
        const matched = m[1] || m[0];
        if (PLACEHOLDER_RE.test(matched)) continue;
        findings.push(`${rel}:${i + 1}: potential ${rule.name} detected (redacted)`);
      }
    }
    if (!PERSONAL_PATH_ALLOWLIST.has(rel) && !isUpstreamPublicCorpus(rel)) {
      PERSONAL_PATH_RE.lastIndex = 0;
      if (PERSONAL_PATH_RE.test(line)) {
        findings.push(`${rel}:${i + 1}: hardcoded local machine path detected`);
      }
    }
  }
}

if (findings.length > 0) {
  console.error(`\n✖ Secret & hygiene check FAILED (${findings.length} finding(s)):`);
  for (const f of findings.slice(0, 30)) console.error(`  - ${f}`);
  if (findings.length > 30) console.error(`  ... and ${findings.length - 30} more`);
  console.error('\nRemove secrets/local paths or store keys in environment variables / .env.local (gitignored) before committing.\n');
  process.exit(1);
}

console.log(`✔ Secret & hygiene check passed (${files.length} ${STAGED_ONLY ? 'staged ' : ''}file(s) scanned, 0 leaks)`);
