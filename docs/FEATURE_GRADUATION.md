# Desk2D Feature Graduation & Soft Gate Policy

Desk2D ships with a **clean Core 2D Drafting + 2D Sheet Nesting UI by default**. Specialized or non-core CAD features (Parametric Constraints, CNC/CAM Joinery & G-Code, Symbol Palettes, CAD LISP/Scripts, Compare/BOM, XREFs, GD&T/Tables, Power Tools, Sheet Sets) are soft-gated behind **Settings (`OPTIONS`) -> Show Preview / Experimental Features** until their interactive CAD workflow is documented and verified.

---

## 1. Core Invariants

1. **Zero Data Loss / Full File Compatibility:** The geometry kernel, canvas renderer, and DWG/DXF/F2D/SVG/PDF parsers & exporters remain 100% active regardless of UI gating. Existing drawings containing constraints, tables, blocks, xrefs, or layouts always open, display, and save cleanly.
2. **Single Source of Truth:** All feature groups, command mappings, and graduation flags live in `src/libs/core/featureRegistry.ts`.
3. **CLI & Test Lab Continuity:** Scripts (.scr, LISP, JavaScript), MCP and the headless CLI keep running every command, so automation and Test Lab suites can exercise and verify Preview features before graduation. The in-app Command Line follows the registry instead: with Preview off it never suggests a Preview command, and a typed or repeated one does not start but shows a short notice with **Turn on Preview**, which turns Preview on and then starts it (`getPreviewGateForCommand` in `featureRegistry.ts`). When a Core and a Preview command share a name or alias, the Core command wins.

---

## 2. How Graduation Works

Each non-core feature group in `FEATURE_REGISTRY` carries explicit sign-off flags AND declarative top-menu metadata:

```ts
{
  id: 'parametric_constraints',
  tier: 'preview',
  l3TestLabVerified: false, // Verified by Test Lab Suite 08 (L3 mouse-first CAD workflow)
  ownerApproved: false,     // Manually reviewed & approved by product owner
  approvedAt: undefined,
  flowDoc: undefined,
  primaryCommands: ['GEOMCONSTRAINT', 'DCDISTANCE', 'PARAMETERS', 'AUTOCONSTRAINT', 'CONSTRAINTINFER'],
  ribbonTabs: ['parametric'], // Drives getVisibleRibbonTabs() automatically — zero hardcoded tab drift!
}
```

### Current Policy (`testlab_and_owner`)
A `preview` feature graduates into the default UI **only when both** `l3TestLabVerified === true` **and** `ownerApproved === true`.

### Future Policy (`testlab_only`)
Once Test Lab L3 flow coverage is trusted to stand alone, change one line in `src/libs/core/featureRegistry.ts`:

```ts
export const FEATURE_GRADUATION_POLICY: FeatureGraduationPolicy = 'testlab_only';
```

`getVisibleRibbonTabs()` derives optional top-menu Ribbon tabs (`Parametric`, `Tools`) automatically from `ribbonTabs` across all enabled groups in `FEATURE_REGISTRY`, and `featureRegistry.test.ts` + `commandHints.test.ts` fail the build if `Ribbon.tsx`, `commandHints.ts`, or `primaryCommands` ever drift out of sync.

---

## 3. Checklist to Graduate a Feature Group (Mandatory)

1. Implement or refine the interactive mouse-first CAD workflow (verb-first & noun-first, non-blocking placement/feedback, actionable errors).
2. Add and pass the L3 workflow test in Test Lab (`Suite 08`).
3. Review the workflow interactively via **Settings -> Show Preview / Experimental Features**.
4. **Top-Menu / Ribbon Discoverability (Default Core Mode — `showPreviewFeatures = false`):**
   - Ensure every `primaryCommands` entry for the group has a real button in `src/components/Ribbon.tsx` (on a visible top-menu tab or QAT) AND matching location in `src/libs/core/commandHints.ts`.
   - Ensure `ribbonTabs` on the group in `src/libs/core/featureRegistry.ts` lists every Ribbon tab where `feat('<groupId>')` is rendered in `Ribbon.tsx` (so `getVisibleRibbonTabs(false)` automatically surfaces its top-menu tab).
5. In `src/libs/core/featureRegistry.ts`, update the group entry:
   - `l3TestLabVerified: true`
   - `ownerApproved: true`
   - `approvedAt: 'YYYY-MM-DD'`
   - `flowDoc: 'docs/flows/<feature>.md'` (or Test Lab report reference)
6. **Help Center, Settings Copy & Website Truth Sync:**
   - Ensure the offline **F1 Help Center** (`src/libs/core/helpContent.ts` & `helpContent.test.ts`) documents the graduated feature.
   - Remove any stale "Preview" mention of the graduated feature from `src/App.tsx` / `src/components/Dialogs.tsx` Settings copy, `ROADMAP.md`, and `website/content/` (`locales/{en,da}.json`, `features.json`, `compare.json`, `test-audit.mjs`).
7. Update `src/libs/core/featureRegistry.test.ts` and `test-lab/e2e/08-cad-workflows-e2e.mjs` (Step 8.1a default Core-mode discoverability check). Note: `test-lab/e2e/07-ui-ux-experience-e2e.mjs` derives expected default Core Ribbon tabs automatically from `featureRegistry.ts`.
8. Run the full verification suite (including Test Lab Suites 01, 02, 07, 08 and all `website/` tests):
   ```bash
   npm run check-secrets
   npm run typecheck
   npm test
   npm run check-licenses
   npm run build:ai
   npm run build
   npm run test:lab:build
   npm run test:lab:ux
   npm run test:lab:workflows
   ```
