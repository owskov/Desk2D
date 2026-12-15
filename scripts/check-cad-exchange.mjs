// Public CI checks the files in Desk2D. Native mode additionally requires an
// installed AutoCAD LT console on the test host. Never passes it user files.
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const args = process.argv.slice(2);
assert(args.every(a => ['--native', '--large'].includes(a)), 'Expected --native and/or --large');
const native = args.includes('--native');
const large = args.includes('--large');
const root = process.cwd();
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
// Source archives can run the portable checks without a Git checkout.
const revision = () => native || fs.existsSync('.git') ? git('rev-parse', 'HEAD') : null;
const commit = revision();
const folder = path.resolve(process.env.DESK2D_EXCHANGE_DIR || 'test-lab/runs/exchange');
fs.mkdirSync(folder, { recursive: true });
const out = fs.mkdtempSync(path.join(folder, 'run-'));
const report = { commit, native, large, started: new Date().toISOString(), passed: false, files: [] };
const sha = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const consoleExe = process.env.DESK2D_LT_CONSOLE ||
  path.join(process.env.ProgramFiles || '', 'Autodesk', 'AutoCAD LT 2027', 'accoreconsole.exe');

function audit(file) {
  const script = path.join(out, 'audit.scr');
  const profile = path.join(out, 'profile');
  const result = spawnSync(consoleExe, ['/i', path.join(out, file), '/s', script, '/l', 'en-US',
    '/isolate', 'DeskExchange' + path.basename(out), profile], {
    cwd: out, windowsHide: true, timeout: 90000, maxBuffer: 32 * 1024 * 1024,
  });
  const log = (result.stdout || Buffer.alloc(0)).toString('utf16le').replace(/\r/g, '');
  fs.writeFileSync(path.join(out, file + '.log'), log.slice(-8192));
  if (result.error) throw result.error;
  assert.equal(result.status, 0, file + ' console exit ' + result.status);
  assert.match(log, /Total errors found\s+0\s+fixed\s+0\s+Erased\s+0\s+objects/i, file + ' AUDIT failed');
  assert.doesNotMatch(log, /ErrorStatus=|discarded\.|Invalid or incomplete DXF/i, file);
  assert.match(log, /Command: _\.LIST/);
  const marker = log.slice(log.lastIndexOf('Command: _.LIST'));
  assert.match(marker, /CIRCLE\s+Layer:[\s\S]*?X=\s*12345\.25000000\s+Y=\s*5678\.12500000[\s\S]*?radius\s+12\.34567000\s[\s\S]*?Command: _\.QUIT/i, file + ' marker missing');
  console.log('AutoCAD LT verified', file);
}

async function run() {
  if (native) {
    assert(fs.existsSync(consoleExe), 'Missing AutoCAD LT console. Set DESK2D_LT_CONSOLE.');
    assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', 'Tracked changes in checkout');
    fs.writeFileSync(path.join(out, 'audit.scr'), [
      '_.AUDIT', '_N', '_.TILEMODE', '1', '_.LUPREC', '8', '_.LIST', '_Last', '', '_.QUIT', '_Y', '',
    ].join('\r\n'), 'ascii');
  }
  const bundle = path.join(out, 'exchange.cjs');
  await build({
    entryPoints: ['test-lab/fixtures/cad-exchange.mjs'], outfile: bundle, platform: 'node',
    bundle: true, external: ['@mlightcad/libredwg-web'], define: { 'import.meta.env': '{}' },
    logOverride: { 'empty-import-meta': 'silent' },
    plugins: [{ name: 'raw', setup(b) {
      b.onLoad({ filter: /jsMacroFrame/ }, r => ({ contents: fs.readFileSync(r.path, 'utf8'), loader: 'text' }));
    } }],
  });
  execFileSync(process.execPath, [bundle, out, ...args], { cwd: root, stdio: 'inherit', timeout: 180000 });
  const files = fs.readdirSync(out).filter(f => /\.(dwg|dxf)$/.test(f)).sort();
  assert.equal(files.length, large ? 22 : 18);
  for (const file of files) {
    const p = path.join(out, file);
    const digest = sha(p);
    if (native) {
      audit(file);
      assert.equal(sha(p), digest, 'Native reader modified ' + file);
    }
    report.files.push({ file, sha256: digest });
  }
  assert.equal(revision(), commit);
  if (native) assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
  report.passed = true;
}

try {
  await run();
  console.log('PASS', commit, report.files.length, native ? 'Desk2D + AutoCAD LT' : 'Desk2D');
} catch (error) {
  report.error = error.message.slice(0, 1000);
  process.exitCode = 1;
  console.error(error);
} finally {
  report.finished = new Date().toISOString();
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(report, null, 2));
  console.log('Report', path.join(out, 'result.json'));
  if (report.passed) {
    for (const { file } of report.files) fs.unlinkSync(path.join(out, file));
    fs.unlinkSync(path.join(out, 'exchange.cjs'));
    fs.rmSync(path.join(out, 'profile'), { recursive: true, force: true });
  }
}
