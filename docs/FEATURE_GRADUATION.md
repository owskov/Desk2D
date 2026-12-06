# Desk2D Feature Graduation & Soft Gate Policy

Desk2D ships with a **clean Core 2D Drafting + 2D Sheet Nesting UI by default**. Specialized or non-core CAD features (Parametric Constraints, CNC/CAM Joinery & G-Code, Symbol Palettes, CAD LISP/Scripts, Compare/BOM, XREFs, GD&T/Tables, Power Tools, Sheet Sets) are soft-gated behind **Settings (`OPTIONS`) -> Show Preview / Experimental Features** until their interactive CAD workflow is documented and verified.

---

## 1. Core Invariants

1. **Zero Data Loss / Full File Compatibility:** The geometry kernel, canvas renderer, and DWG/DXF/F2D/SVG/PDF parsers & exporters remain 100% active regardless of UI gating. Existing drawings containing constraints, tables, blocks, xrefs, or layouts always open, display, and save cleanly.
2. **Single Source of Truth:** All feature groups, command mappings, and graduation flags live in `src/libs/core/featureRegistry.ts`.
3. **CLI & Test Lab Continuity:** Direct CLI invocation remains available so scripts and automated Test Lab suites can exercise and verify Preview features before graduation.

---

## 2. How Graduation Works

Each non-core feature group in `FEATURE_REGISTRY` carries two explicit sign-off flags:

```ts
{
  id: 'parametric_constraints',
  tier: 'preview',
  l3TestLabVerified: false, // Verified by Test Lab Suite 08 (L3 mouse-first CAD workflow)
  ownerApproved: false,     // Manually reviewed & approved by product owner
  approvedAt: undefined,
  flowDoc: undefined,
}
```

### Current Policy (`testlab_and_owner`)
A `preview` feature graduates into the default UI **only when both** `l3TestLabVerified === true` **and** `ownerApproved === true`.

### Future Policy (`testlab_only`)
Once Test Lab L3 flow coverage is trusted to stand alone, change one line in `src/libs/core/featureRegistry.ts`:

```ts
export const FEATURE_GRADUATION_POLICY: FeatureGraduationPolicy = 'testlab_only';
```

No component code changes are required — Ribbon tabs, Ribbon tools, CommandBar autocomplete, and the Settings status table all update automatically from `featureRegistry.ts`.

---

## 3. Checklist to Graduate a Feature Group

1. Implement or refine the interactive mouse-first CAD workflow (verb-first & noun-first, non-blocking placement/feedback, actionable errors).
2. Add and pass the L3 workflow test in Test Lab (`Suite 08`).
3. Review the workflow interactively via **Settings -> Show Preview / Experimental Features**.
4. In `src/libs/core/featureRegistry.ts`, update the group entry:
   - `l3TestLabVerified: true`
   - `ownerApproved: true`
   - `approvedAt: 'YYYY-MM-DD'`
   - `flowDoc: 'docs/flows/<feature>.md'` (or Test Lab report reference)
5. Update `src/libs/core/featureRegistry.test.ts` and `test-lab/e2e/07-ui-ux-experience-e2e.mjs` expected default Ribbon tab count if the group owns an exclusive Ribbon tab (`Parametric` or `Tools`).
6. Run the full verification suite:
   ```bash
   npm run check-secrets
   npm run typecheck
   npm test
   npm run check-licenses
   npm run build:ai
   npm run build
   ```
