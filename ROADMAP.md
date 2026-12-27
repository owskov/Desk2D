# Desk2D Technical Product Roadmap

Desk2D follows a quality-first engineering rollout: ship a rock-solid core 2D CAD studio by default, verify each workflow with automated tests, and graduate advanced feature groups into the default UI one by one without overwhelming users.

---

## Stable Core 2D Foundation *(Current)*
- **Core 2D Drafting UI & Graduated Toolsets by default:** Clean, customizable Ribbon (`Options` / right-click tabs to hide or show any top-menu tab) and command line controlled by [`src/libs/core/featureRegistry.ts`](./src/libs/core/featureRegistry.ts), while remaining specialized modules stay safely opt-in under **Settings (`OPTIONS`) → Show Preview / Experimental Features** (`docs/FEATURE_GRADUATION.md`).
- **Graduated Active Feature Groups:**
  - **Academy** (`academy_mode`, planned for the next release): View → Academy (`ACADEMY`) shows guides beside the drawing. The panel starts off. Videos open only on request.
  - **Box Maker** (`laser_box_maker`, planned for the next release): Output → Box Maker (`FINGERBOX`) creates five or six plates with the cut width included. Cut List still requires Preview.
  - **2D Sheet Nesting Studio** (`nesting_2d` — graduated 2026-12-06): true-shape multi-sheet 2D nesting (`NEST`) with multi-file batch import and per-sheet DXF export.
  - **Remnant Nesting** (`nesting_remnant` — graduated 2026-12-25, standard from the next release): nest parts inside a leftover plate (`NESTREMNANT`) — any closed outline, also L-shaped, skewed or with holes — with margin, kerf and rotation; 2D Nesting points a remnant drawn among the parts to it instead of nesting it as a part.
  - **Power Edit & CAD Utilities** (`power_edit_tools` — graduated 2026-12-08): 30 one-click selection, modify, draw, text/block, and cleanup tools (`CALIBRATE`, `REVERSE`, `SLOT`, `SIMPLIFYCURVES`, `LASSO`, `SELECTSIMILAR`, `NCOPY`, etc.).
  - **Block Editor, Attributes & XREFs** (`advanced_blocks_xref` — graduated 2026-12-08): `BEDIT`, `DYNBLOCKEDITOR`, `ATTDEF`/`ATTEDIT`/`ATTSYNC`, `WBLOCK`, `XREF`/`XATTACH`/`XCLIP`/`XBIND`, `RENAMEANONBLOCKS`.
  - **Engrave File Name (DXF batch)** (`dxf_engrave_filename` — graduated 2026-12-08): single-line stroke text engraving on dedicated layer/pen for open drawings or 100+ DXF batches (`ENGRAVETEXT`).
  - **Sheet Sets, Publish, Packaging & Drafting Views** (`sheets_publish_packaging` + `view_drafting_aids` — graduated 2026-12-08): `LAYOUT`, `MVIEW`, `VPLAYER`, `PAGESETUP`, `PUBLISH`, `SHEETSET`, `PLOTSTYLE`, `ETRANSMIT`, `LAYERSTATE`, `ISOPLANE`, `VPORTS`.
  - **Parametric & 2D Constraints** (`parametric_constraints` — graduated 2026-12-08): `GEOMCONSTRAINT`, `DIMCONSTRAINT`, `PARAMETERS`, `AUTOCONSTRAINT`, `DOFCHECK`, `CONSTRAINTINFER`.
  - **Compare, BOM Extraction & Client Review** (`compare_data_qa` — graduated 2026-12-08): `DWGCOMPARE`, `COUNT`, `DATAEXTRACTION`, `PREEXPORTAUDIT`, `AUDIT`, `TRACE`, `SHAREVIEWER`, `IMPORTREDLINES`.
  - **Symbol Library & Smart Domain Tools** (`symbol_library` — graduated 2026-12-08): `TOOLPALETTES`, `WALLOPENING`, `ROOMTAG`, `WIRECONNECT`, `AUTOWIRENUM`, `WIREREPORT`.
  - **Regions, 2D Booleans & Specialty Curves** (`regions_boolean_curves` — graduated 2026-12-09): `REGION`, `UNION`, `SUBTRACT`, `INTERSECT`, `GRADIENT`, `SUPERHATCH`, `SPIRAL`, `SKETCH`, `SPLINECV`, `ELLIPSEARC`, `BLEND`.
  - **Adobe Illustrator (.ai) & AI → Laser Studio** (`ai_laser_studio` — graduated 2026-12-09): `AIIMPORT`, `AILASER` (direct `.ai` import plus automatic CUT/SCORE/ENGRAVE repair, stencil bridges, tangent arc fitting, and full-browser before/after preview).
  - **Laser Clean (DXF/DWG, one drawing or a batch)** (`dxf_laser_cleanup` — graduated 2026-12-25): `LASERCLEAN` removes title blocks, dimensions, texts, bend lines and symbols from one drawing or 100+ customer DXF/DWG files, keeps every cut once, marks unknown layers to check, cleans only the packed parts after 2D Nesting, and saves a ZIP without changing the original files.
  - **Find Blocks** (`find_blocks` — graduated 2026-12-25): `FINDBLOCKS` on Insert turns repeated loose geometry, such as exploded blocks in imported DXF/DWG, into inserts of one block in one Undo step.
  - **Scripts & Macros** (`automation_scripting` — graduated 2026-12-25): `SCRIPT`, `APPLOAD`, `JSRUN` and `ALIASEDIT` on Tools run .scr command scripts, CAD LISP and isolated JavaScript macros as one Undo step. Opening a drawing never runs a script.
- **Local-first distribution:**
  - Zero-install local browser edition at [desk2d.com/app/](https://desk2d.com/app/) (+ `/app/source/` GPL-3.0 corresponding source).
  - Windows x64 installer (`.exe` / `.msi`) and Click-and-Run portable ZIP on GitHub Releases.
- **Format & engine reliability:** Local DWG (R9–R2018 read), ASCII/Binary DXF, Adobe Illustrator (`.ai`) vector import, editable vector `PDFIMPORT`, `SVGIMPORT`, `PLOT` vector PDF, and automated Test Lab Release-Candidate gates.

## Gradual Feature Graduation (Opt-In Preview)
Remaining preview feature groups in [`src/libs/core/featureRegistry.ts`](./src/libs/core/featureRegistry.ts) stay opt-in under **Settings (`OPTIONS`) → Show Preview / Experimental Features** until final owner sign-off (`l3TestLabVerified: true`, `ownerApproved: true`):

- **CAM & CNC Fabrication** (`cam_nesting`: `GEOMDOCTOR`, `DOGBONE`, `KERFCOMP`, `GCODEOUT`, `CUTLIST`)
- **Split Parts (Multi-Part Sheets)** (`split_parts`: `SPLITPARTS`)
- **Tables, GD&T, Fields & Styles** (`advanced_annotate_gdt`: `TABLE`, `DATALINK`, `TOLERANCE`, `FIELD`, `STYLE`, `DIMSTYLE`, `QDIM`, etc.)

---

## Website Truth Invariant
**`desk2d.com` always reflects what is actually active in the app:**
- `website/build.mjs` reads [`src/libs/core/featureRegistry.ts`](./src/libs/core/featureRegistry.ts) directly on every build.
- Features and comparison-table rows backed by non-graduated preview groups are automatically marked **Experimental / Preview** (`Eksperimentel`) across the homepage highlights, `/features/` catalog, and comparison matrix.
- When a feature group graduates in `src/libs/core/featureRegistry.ts`, rebuilding `website/` automatically promotes its website status on the next release.
