# Suite 08 — per-feature-group L3 workflow sections (`8.G`)

Every Preview feature group (see `src/libs/core/featureRegistry.ts`) gets **one file here**:
`test-lab/e2e/08-groups/<groupId>.mjs`. Suite 08 loads them all automatically, so parallel
branches never edit the same lines of `08-cad-workflows-e2e.mjs`.

```js
// test-lab/e2e/08-groups/<groupId>.mjs
export default {
  id: '<groupId>',                // exactly the featureRegistry id
  title: 'Short description of the workflows covered',
  commands: ['CMD1', 'CMD2'],     // every command of the group that this file exercises
  async run(ctx) {
    const { page, context, guards } = await ctx.openWorkflowPage(); // Preview ON, 1440x900
    try {
      await ctx.recordStep('<Feature>', 'Ribbon > Tab > Button', 'Verb-First (0 selection)', async () => {
        // drive the UI with the mouse like a real user, then assert the outcome
        return 'what was verified';
      });
      ctx.assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
```

`ctx` provides: `browser`, `baseUrl`, `assert`, `submitCli`, `recordStep`, `openWorkflowPage({ viewport, enablePreview })`,
`ensurePreviewFeaturesEnabled`, `startBlankViaRibbon`, `startSampleViaQuickSetup`, `getActiveDoc`, `worldToPagePoint`, `clickRibbonTab`,
`clickRibbonTool`, `waitRaf`, `inspectOpenModalForDeadEnd`.

## What each group section must prove (AGENTS.md §7)

For **every command in the group** (not only the ones with a Ribbon button):

1. **Ribbon reachable** — the command has a visible Ribbon button (Preview ON) that starts it.
2. **Verb-first** — with 0 objects selected the command asks for a selection / offers an escape hatch;
   it never silently stops, never opens a dead-end modal, never acts on the whole drawing without confirmation.
3. **Noun-first** — with a valid selection it runs directly on that selection.
4. **Canvas placement** — anything placed (tables, fields, symbols, xrefs, viewports…) is placed on the canvas
   with ghost preview + OSNAP, not via raw X/Y inputs or dumped at the viewport centre.
5. **Visible, correct outcome** — after commit no modal covers the result; assert the actual geometry/data
   (entity count, layer, coordinates, file content), not just that "something happened".
6. **Actionable errors** — 0 eligible objects gives a clear message with a remediation, never a silent 0-result.
7. **Esc / Undo** — Esc cancels without orphans; one Undo reverts the whole operation.

Use the group's internal review report checklist as the test-case list.

## Running only your group

```bash
npm run test:lab:build                                   # build the v1-test profile first
node test-lab/e2e/08-cad-workflows-e2e.mjs --only <groupId>   # or SUITE08_ONLY=<groupId>
node test-lab/e2e/08-cad-workflows-e2e.mjs --only core        # only the built-in 8.1–8.x tests
node test-lab/e2e/08-cad-workflows-e2e.mjs --only groups      # every 8.G section, without the core tests
```

Without `--only`, the full suite (built-ins + every group) runs — that is the gate on `main`.

For Danish Parametric review screenshots, set `PARAMETRIC_REVIEW_DIR` to an ignored output
directory and set `PARAMETRIC_REVIEW_WIDTH` to `1280` or `1920` before running
`--only parametric_constraints`. The group saves each command's verified outcome in a subdirectory
named for the viewport width.

## Before a branch reports done

Merge `main` into the branch, rebuild the test lab, then run **every** group section plus the core
workflows, so a change in one group cannot silently break another:

```bash
node test-lab/scripts/build-profiles.mjs --verify-mutant-guard
node test-lab/e2e/08-cad-workflows-e2e.mjs --only groups
node test-lab/e2e/08-cad-workflows-e2e.mjs --only core
```

`--only` also accepts a comma-separated list (e.g. `--only cam_nesting,sheets_publish_packaging`), and `--only=a,b`
means the same. An unknown flag or group name stops the run with exit code 2 and a message, before any browser starts.
Each step should assert the **visible** outcome (canvas pixels, dialog text, written file contents),
not only document properties.
