# Free2dCad Agent Skill Guide (2D CAD)

Use this skill whenever an LLM or autonomous agent creates, inspects, edits, measures, converts, or audits **2D CAD drawings** using Free2dCad's 14 structured tools (via MCP, the built-in AI & Voice Assistant, or the headless CLI).

## Core Principles

1. **Strictly 2D coordinates:** Every point is `{ x, y }` in the drawing's active unit (`mm`, `cm`, `m`, `in`, `ft`). Y increases **upward** (standard Cartesian CAD coordinates); angles in `cad_add_entities` and `cad_modify_entities` are in **degrees** counter-clockwise from `+X`.
2. **Inspect first, draft second, verify visually last:**
   - Start with `cad_inspect_summary` (or `cad_new_drawing`) so you know units, layers, blocks, and extents.
   - Use `cad_query_entities` with `layer`, `type`, `bbox`, or `limit`/`offset` instead of dumping entire drawings.
   - After making geometry changes, call `cad_measure_and_check` (`mode: "audit"`) and `cad_render_preview` (`showGrid: true`, `showAxes: true`) to confirm proportions, text placement, and overlaps.
3. **Layer discipline:** Keep geometry organized on semantic layers (`0`, `DIMENSIONS`, `CENTER`, `HIDDEN`, `HATCH`, `TEXT`, `A-WALL`, `A-DOOR`, etc.). Create layers with `cad_manage_layers_blocks` (`action: "add_layer"`) or pass `autoCreateLayers: true` on `cad_add_entities`.
4. **Atomic & undoable edits:** Every mutating tool call records an undo step (`cad_undo_redo`). If a batch fails validation, the drawing is untouched.

## Tool Catalog (14 Tools)

| Tool | Purpose |
|---|---|
| `cad_new_drawing` | Create a blank (`mm`/`cm`/`m`/`in`/`ft`) or template (`floorplan`, `flange`) drawing |
| `cad_open` | Open `.f2d`, `.dxf`, `.dwg`, or `.pdf` from workspace path or inline content |
| `cad_save_or_export` | Save/export `.f2d` (lossless), `.dxf`, `.dwg`, `.svg`, or `.pdf` |
| `cad_undo_redo` | Undo or redo 1–50 recent steps |
| `cad_run_script` | Run multi-line 2D CAD `.scr` batch commands (`LINE`, `PLINE`, `RECTANG`, `CIRCLE`, `ARC`, `FILLET`, `OFFSET`, `TRIM`, `EXTEND`, `ARRAY`, `HATCH`, `DIMLINEAR`, `TEXT`) |
| `cad_run_lisp` | Run sandboxed 2D CAD LISP (`.lsp`) for parametric/procedural drafting |
| `cad_add_entities` | Batch-add validated entities (`line`, `rect`, `polyline`, `circle`, `arc`, `ellipse`, `spline`, `point`, `text`, `mtext`, `dimension`, `hatch`, `leader`, `insert`) |
| `cad_modify_entities` | `move`, `rotate`, `scale`, `mirror`, `explode`, `set_properties`, or `delete` by entity IDs (supports `copy: true`) |
| `cad_manage_layers_blocks` | `add_layer`, `update_layer`, `delete_layer`, `set_current_layer`, `create_block`, `delete_block`, `purge`, `set_units`, `update_dimstyle` |
| `cad_inspect_summary` | Token-compact drawing overview (units, layers, blocks, counts, bbox, audit count) |
| `cad_query_entities` | Paginated spatial/type/layer/text entity query with bounding boxes and metrics |
| `cad_measure_and_check` | `distance`, `area`, `intersections`, `audit`, `overkill`, `count`, `compare` |
| `cad_render_preview` | Annotated SVG (or optional PNG) preview with coordinate grid, axis ticks, scale bar, and optional `#id` labels |
| `cad_get_ui_context` | Live selection (`selectedIds`), active layer, space, and viewport bounds from the open UI (bound to session `"default"`; named sessions report headless state) |

## Drafting Tips

- **Simple batches:** Prefer `cad_add_entities` (exact JSON coordinates, angles in degrees, `rect` shorthand).
- **Parametric patterns (bolt circles, stairs, grids):** Prefer `cad_run_lisp` using `repeat`, `polar`, and `(command "CIRCLE" ...)`.
- **CAD command macros (`FILLET`, `OFFSET`, `TRIM`, `ARRAY`):** Prefer `cad_run_script`.
- **Dimensioning:** Place `dimension` entities on `DIMENSIONS` with `textPos` offset cleanly outside the part outline so dimension text never collides with geometry.
- **Lossless storage:** Always save editable source files as `.f2d`, and export `.dxf`, `.dwg`, `.svg`, or `.pdf` as deliverables.
