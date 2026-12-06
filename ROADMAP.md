# Desk2D Technical Product Roadmap

Desk2D follows a quality-first engineering rollout: ship a rock-solid core 2D CAD studio by default, verify each workflow with automated tests, and graduate advanced feature groups into the default UI one by one without overwhelming users.

---

## Stable Core 2D Foundation *(Current)*
- **Core 2D Drafting UI & 2D Sheet Nesting by default:** Clean, distraction-free Ribbon and command line controlled by [`src/libs/core/featureRegistry.ts`](./src/libs/core/featureRegistry.ts) (`core_drafting` + graduated `nesting_2d`), while remaining specialized modules stay safely opt-in under **Settings (`OPTIONS`) → Show Preview / Experimental Features** (`docs/FEATURE_GRADUATION.md`).
- **2D Sheet Nesting Studio (`nesting_2d` — graduated 2026-12-06):** Built-in true-shape multi-sheet 2D nesting (`NEST`) with multi-file DXF/DWG/SVG batch import, Excel-style parts spreadsheet, grain/rotation controls, and per-sheet DXF export directly in the default **Output** tab.
- **Local-first distribution:**
  - Zero-install local browser edition at [desk2d.com/app/](https://desk2d.com/app/) (+ `/app/source/` GPL-3.0 corresponding source).
  - Windows x64 installer (`.exe` / `.msi`) and Click-and-Run portable ZIP on GitHub Releases.
- **Format & engine reliability:** Local DWG (R9–R2018 read), ASCII/Binary DXF, editable vector `PDFIMPORT`, `SVGIMPORT`, `PLOT` vector PDF, and automated Test Lab Release-Candidate gates.

## Gradual Feature Graduation
Preview feature groups in [`src/libs/core/featureRegistry.ts`](./src/libs/core/featureRegistry.ts) graduate into the default UI **one group at a time** once they pass interactive UI polish and automated Test Lab L3 workflow verification (`l3TestLabVerified: true`, `ownerApproved: true`):

- **CAM & CNC Fabrication** (`cam_nesting`: `KERFCOMP`, `DOGBONE`, `FINGERJOINT`, `TABSLOT`, `CUTLIST`, `GEOMDOCTOR`, `GCODEOUT`)
- **Parametric & 2D Constraints** (`parametric_constraints`: `GEOMCONSTRAINT`, `DIMCONSTRAINT`, `PARAMETERS`, `DOFCHECK`)
- **Symbol Library & Smart Domain Tools** (`symbol_library`: `TOOLPALETTES`, `WALLOPENING`, `ROOMTAG`, `WIRECONNECT`)
- **Block Editor, Attributes & XREFs** (`advanced_blocks_xref`: `BEDIT`, `DYNBLOCKEDITOR`, `ATTDEF`, `XREF`)
- **Compare, BOM Extraction & Client Review** (`compare_data_qa`: `DWGCOMPARE`, `COUNT`, `SHAREVIEWER`, `IMPORTREDLINES`)
- **Power Edit, Tables/GD&T, Sheet Sets & Scripting** (`power_edit_tools`, `advanced_annotate_gdt`, `sheets_publish_packaging`, `automation_scripting`)

---

## Website Truth Invariant
**`desk2d.com` always reflects what is actually active in the app:**
- `website/build.mjs` reads [`src/libs/core/featureRegistry.ts`](./src/libs/core/featureRegistry.ts) directly on every build.
- Features and comparison-table rows backed by non-graduated preview groups are automatically marked **Experimental / Preview** (`Eksperimentel`) across the homepage highlights, `/features/` catalog, and comparison matrix.
- When a feature group graduates in `src/libs/core/featureRegistry.ts`, rebuilding `website/` automatically promotes its website status on the next release.
