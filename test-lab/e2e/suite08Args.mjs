// Command-line arguments of Suite 08 (08-cad-workflows-e2e.mjs). Kept apart so they can be tested without a browser.
// `--only a,b` and `--only=a,b` mean the same. Anything else stops the run with a clear message, so a typo never
// silently runs the whole suite (startup-cleanup-sprog-01).

export class Suite08ArgError extends Error {}

const USAGE = 'Suite 08 understands: --only <groups>, --only=<groups> (comma-separated group ids, 8.1a, core or groups), --record-history, --release-candidate';

export function parseSuite08Args(argv) {
  const out = { only: undefined, recordHistory: false, releaseCandidate: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--record-history') out.recordHistory = true;
    else if (arg === '--release-candidate') out.releaseCandidate = true;
    else if (arg === '--only' || arg.startsWith('--only=')) {
      const value = arg === '--only' ? argv[++i] : arg.slice('--only='.length);
      if (value === undefined || value.startsWith('-') || !value.trim()) {
        throw new Suite08ArgError(`--only needs one or more group names, e.g. --only startup_cleanup,command_comma. ${USAGE}`);
      }
      if (out.only !== undefined) throw new Suite08ArgError(`Give --only once, with the groups comma-separated. ${USAGE}`);
      out.only = value;
    } else throw new Suite08ArgError(`Unknown argument "${arg}". ${USAGE}`);
  }
  return out;
}

/** The sections named in `only`, or a Suite08ArgError naming every unknown one. */
export function checkSuite08Sections(only, groupIds) {
  const wanted = String(only).split(',').map((s) => s.trim()).filter(Boolean);
  if (wanted.length === 0) throw new Suite08ArgError(`No Suite 08 sections selected. ${USAGE}`);
  if (wanted.includes('groups') && groupIds.length === 0) throw new Suite08ArgError('No Suite 08 groups found');
  const valid = new Set(['8.1a', 'core', 'groups', ...groupIds]);
  const unknown = wanted.filter((s) => !valid.has(s));
  if (unknown.length) {
    throw new Suite08ArgError(`Unknown Suite 08 group${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. The groups are the ids in test-lab/e2e/08-groups/*.mjs, plus 8.1a, core and groups.`);
  }
  return wanted;
}
