# Desk2D Product & Release Roadmap

Desk2D follows a disciplined, quality-first rollout: ship a rock-solid core 2D CAD studio first, prove each workflow with real videos and automated tests, and graduate advanced feature groups one by one without overwhelming new users.

---

## Phase 1 — Stable Core 2D Release *(Current)*
- **Core 2D Drafting UI by default:** Clean, distraction-free Ribbon and command line controlled by [`src/libs/core/featureRegistry.ts`](./src/libs/core/featureRegistry.ts) (`core_drafting`), while advanced modules remain safely opt-in under **Settings (`OPTIONS`) → Show Preview / Experimental Features** (`docs/FEATURE_GRADUATION.md`).
- **Frictionless distribution:**
  - Zero-install local browser edition at [desk2d.com/app/](https://desk2d.com/app/) (+ `/app/source/` GPL-3.0 corresponding source).
  - One-click Windows x64 installer (`.exe` / `.msi`) + Click-and-Run portable ZIP on GitHub Releases.
- **Format & engine reliability:** Local DWG (R9–R2018 read), ASCII/Binary DXF, editable vector `PDFIMPORT`, `SVGIMPORT`, `PLOT` vector PDF, and full Test Lab Release-Candidate gates.

## Phase 2 — Demo Videos & YouTube Channel
- Produce concise, unretouched real-time workflow videos covering the stable core 2D workflows (opening/measuring received DWGs, classic command-line drafting, layers/blocks/dimensions, PDF import & scaled plotting, and 1-click Windows installation).
- Launch the Desk2D YouTube channel with clear English and Danish walkthroughs linked from `desk2d.com`.

## Phase 3 — Public Launch & Social Sharing
- **Denmark-first rollout (`desk2d.com/da/`):** Share with Danish engineering, drafting, carpentry, CNC/maker networks and LinkedIn.
- **International rollout (`desk2d.com/`):** Share with global 2D CAD, AutoCAD LT switcher, maker, and open-source communities once initial Danish Beta feedback is incorporated.

## Phase 4 — Gradual Feature Rollout (+ Video per Feature)
Graduate preview feature groups from [`src/libs/core/featureRegistry.ts`](./src/libs/core/featureRegistry.ts) into the default UI **one group at a time**, each accompanied by:
1. Mouse-first interactive UI polish and error handling.
2. Automated Test Lab L3 workflow verification (`l3TestLabVerified: true`) + owner sign-off (`ownerApproved: true`).
3. A dedicated real-time feature video published on YouTube and linked on `desk2d.com`.

Planned graduation candidates (already implemented in the engine as opt-in Preview):
- **CAM, Nesting & Fabrication** (`cam_nesting`: true-shape 2D `NEST`, `KERFCOMP`, `DOGBONE`, `FINGERJOINT`, `TABSLOT`, `CUTLIST`, `GEOMDOCTOR`, `GCODEOUT`)
- **Parametric & 2D Constraints** (`parametric_constraints`: `GEOMCONSTRAINT`, `DIMCONSTRAINT`, `PARAMETERS`, `DOFCHECK`)
- **Symbol Library & Smart Domain Tools** (`symbol_library`: `TOOLPALETTES`, `WALLOPENING`, `ROOMTAG`, `WIRECONNECT`)
- **Block Editor, Attributes & XREFs** (`advanced_blocks_xref`: `BEDIT`, `DYNBLOCKEDITOR`, `ATTDEF`, `XREF`)
- **Compare, BOM Extraction & Client Review** (`compare_data_qa`: `DWGCOMPARE`, `COUNT`, `SHAREVIEWER`, `IMPORTREDLINES`)
- **Power Edit, Tables/GD&T, Sheet Sets & Scripting** (`power_edit_tools`, `advanced_annotate_gdt`, `sheets_publish_packaging`, `automation_scripting`)

---

## Mandatory Cross-Cutting Rule — Website Truth Invariant
**`desk2d.com` must always reflect what is actually active in the app:**
- `website/build.mjs` reads [`src/libs/core/featureRegistry.ts`](./src/libs/core/featureRegistry.ts) directly on every build.
- Features and comparison-table rows backed by non-graduated preview groups are automatically marked **Experimental / Preview** (`Eksperimentel`) across the homepage highlights, `/features/` catalog, and 35-row comparison matrix — never advertised as default-UI `Auto / Full`.
- When a feature group graduates in `src/libs/core/featureRegistry.ts`, rebuilding `website/` automatically promotes its website status on the next release.
