# BatchFileStudio — shared batch-file UI

One batch experience for every Desk2D operation that processes many files (DXF laser cleanup,
engrave filename/text, …). Do **not** build a second list/preview/save UI — plug an operation in here.

- UI: `src/components/batch/BatchFileStudio.tsx`
- Pure model (Vitest-covered): `src/libs/batch/batchModel.ts`
- Reference operation: `src/components/LaserCleanupDialog.tsx` (`LASERCLEAN`)

## What the studio gives you

- Add files (`+ Add Files…`), a whole folder (`+ Add Folder…`), or drag & drop files/folders; 100+ files are fine.
  Duplicates and unsupported extensions are skipped with a message.
- Advanced list: Save checkbox, #, file, status, free-text **Note**, warnings, **your columns**, remove.
  Click a header to sort (natural order), search box (file/note/warning), filter chips
  (All / To check / Errors / Not reviewed / With note / Excluded).
- Keyboard: ↑/↓, PgUp/PgDn browse from anywhere in the studio (outside text fields); in the list also
  Home/End, Space include/exclude, Enter edits the note (↑/↓ keep editing notes row by row), Del removes;
  Esc closes (asks first when results are unsaved; Esc on that question = keep working). Focus moves to the list after files are added.
- **Reviewed**: a row counts as reviewed only when the user opens it (click, keys, Prev/Next) — never by
  auto-selection. Re-processing (rules/exceptions changed) clears the mark and the "✓ saved" badge; the new
  result needs a fresh pick (clicking the already selected row counts). The footer shows how many saveable
  files were not reviewed.
- Queue: one item at a time; the selected row is processed first. Adding files never overwrites results
  that arrived meanwhile. The first real files take a `custom` source (e.g. "current drawing") out of the
  batch save (the user can tick it again).
- **Before / after** of the selected file — side by side or with a slider — plus Prev/Next buttons.
- Per-file **exceptions**: each rule in `operation.rules` can be forced on/off for one file (re-processes it).
  An optional `visibleFor(item)` predicate limits a rule to applicable rows.
- **Save** writes nothing until pressed. An operation can set `downloadOnly` to always use a ZIP download,
  as Laser Cleanup does to keep DXF writes away from the source paths. Folder saving uses the File System Access API and asks
  before overwriting existing output or report files. "Overwrite" writes exactly the confirmed snapshot and
  only the confirmed names — a file that appears in the folder after the check stops the save untouched, and a
  save that stops part-way lists the files it wrote and keeps the rest "not saved". An open overwrite prompt is
  cancelled (with a banner) as soon as an edit, the naming/report/target choice, `configKey` or `outputKey`
  changes. Each target name is re-checked right before it is written; the File System Access API has no atomic
  create-only write, so a file created by another program in that last instant can still be replaced — the
  re-check narrows, but cannot close, that window. A folder-read error other than "not found" stops the save.
  After every await (folder picker, folder check, each write) the snapshot is compared with the current
  edit revision, `configKey`, `outputKey` and naming/report/target choice; a change stops the save before
  the next write (also right after the file is opened for writing, before any byte goes out), and closing
  the studio stops a running save. Files written before such a stop are listed but not marked "✓ saved".
  "Retry failed files" counts as unsaved output; adding nothing (duplicates, unsupported files) does not.
  Notes have their own revision: they count as saved only once a report holding them was written (Save
  with "Report", or the CSV/JSON download). A note edit does not make written output files outdated
  (unless `reprocessOnNoteChange`); while "Report" is on it stops / cancels a save like any edit, because
  the report holds the notes. A stop that arrives while bytes are being written aborts that file (the
  writable stream is discarded, never committed). A failure while opening, writing or committing
  (`close()`, where Chromium checks quota) aborts the stream and removes the empty new file. An empty file created for a write that is then stopped is
  removed again (only when the name was free before). Closing while a save runs asks first; the stop is
  logged with the files already written. An edit during the LAST write also stops "✓ saved".
  Output names = original + suffix (default) or same name.
  Optional report (`<id>-report.csv` + `.json`) with the generic columns + your `reportFields`.
- Optional `applyToDrawing` action for `custom` sources (e.g. the open drawing → one Undo step). `apply` must
  not close the studio: the studio closes itself when nothing else is open, otherwise it stays open with a
  banner (Apply never discards unsaved batch work). Apply waits for pending note edits and is **one-shot** per
  item: after Apply the button stays disabled ("Already applied") for the rest of the session — the source
  still holds the pre-Apply drawing, so a second Apply could never be correct.

## Operation contract

```ts
const op: BatchOperation<MyResult> = {
  id: 'engrave',                     // used for zip/report names
  title: 'Engrave File Name (Batch)',
  accept: '.dxf', acceptLabel: '.DXF',
  outputExt: '.dxf', defaultSuffix: '_engraved',
  rules: [{ id: 'addName', label: 'Engrave name', defaultOn: true }], // optional per-file exceptions
  configKey: JSON.stringify(settings), // change ⇒ every item is re-processed
  outputKey: JSON.stringify(output),   // optional: output-only settings (no re-process; clears "saved", stales Save)
  process: async (item) => ({ result, warnings: [] }),  // item.source.file / item.overrides / item.note
  columns: [{ id: 'text', header: 'Text', value: (it) => it.result?.text ?? '' }], // sortable: false = plain header
  renderPreview: (item, side) => <svg …/>,              // 'before' | 'after', same viewBox for both
  renderDetails: (item) => <div>…</div>,                // optional
  buildOutput: async (item) => ({ fileName: item.fileName, bytes, mimeType: 'application/dxf' }), // sync or async; null = not saved
  canSave: (item) => Boolean(item.result?.hasOutput),   // optional: excluded from "Save N" when false
  reprocessOnNoteChange: true,                          // optional: note feeds the output (debounced 400 ms; Save waits)
  onRemoveItems: (ids) => ids.forEach((id) => cache.delete(id)), // optional: drop per-item caches
  itemVerb: 'engraved',                                 // optional: "3 engraved file(s) are not saved yet"
  reportFields: (item) => ({ engraved: item.result?.text ?? '' }),  // optional
  reportMeta: () => ({ settings }),                       // optional
  settingsPanel: <MySettings />,                          // optional global settings
};
<BatchFileStudio operation={op} initialSources={[]} onClose={…} onDownload={(blob, name) => …} onLog={…} />
```

`buildOutput` may return any file name — the studio replaces it with the user's naming choice
(`buildBatchOutputFileName` + `uniquifyBatchFileNames`). Keep `process` pure and fast (it runs one file at a
time and yields to the UI between files). Do not cache failed reads in `process` — "Retry failed files"
re-queues errors and expects a fresh attempt. Save builds one snapshot (files, names, report, edit revision); the
folder overwrite prompt writes exactly that snapshot. The snapshot is built from ONE operation object
(`buildOutput`, `reportFields`, `reportMeta` of the moment Save was pressed); if `configKey` or any saved item
changes while an async `buildOutput` runs, nothing is written and the user is asked to save again — so
anything an async `buildOutput` reads must be part of `configKey`. The same holds for `outputKey` — put output-only settings (format, layer, colour) there. The report's `savedAs` is this save only; the JSON report lists `notSaved` (files that produced no output or failed to build). The report has a `reviewed` column and the JSON summary honours `canSave`. All additions after the first commit are optional fields, so
existing operations keep compiling.

## Editable columns and per-file fields (added by the engrave operation)

- A column with `editable: { placeholder?, ariaLabel?, maxLength? }` renders an inline input. It shows
  `item.fields[col.id]` once the user typed something, otherwise `col.value(item)` (e.g. the template result).
  Typing stores the value in `item.fields` and re-processes that one item; ↺ clears it again. ↑/↓ move between
  rows in the same column (like the note). Editable columns sort by what the row shows (the user's text, else
  `value`). Fields are searched (except keys starting with `_`, meant for internal per-file data such as a JSON
  placement) and can go into `reportFields`.
- `saveBlocker(item)` (optional) returns a short reason when a processed item must not be written (e.g. text does not
  fit). Blocked items are left out of the Save count and named in the banner after Save (ZIP and folder).
- `saveCustomSources: false` (optional, default `true`) keeps `custom` sources such as the open drawing out of batch
  Save. The row shows ✎ instead of the Save checkbox; it is changed in place with `applyToDrawing`.
- `applyToDrawing.apply(item, { itemCount })` gets the number of rows, e.g. to close the studio when the drawing
  is the only row and keep a batch open otherwise.
- Prop `hidden` parks the studio without unmounting it (rows, edits and results are kept, Esc is ignored), e.g.
  while the user places something on the canvas; the host shows it again afterwards.
- `renderPreview(item, side, api)` and `renderDetails(item, api)` receive `api.setFields(patch)` so an operation
  can store per-file data (e.g. a manual placement dragged in the preview) and re-process the item.
  `setFields(patch, { quiet: true })` re-processes without marking unsaved edits (refresh, not a user edit);
  `api.itemCount` is the current number of rows.

## Test ids (for Suite 08)

`batch-file-studio` (card, `data-operation`), `bfs-file-input`, `bfs-folder-input`, `bfs-add-files`, `bfs-row`
(`data-file`, `data-status`), `bfs-note-input`, `bfs-include`, `bfs-search`, `bfs-filter-<id>`, `bfs-sort-<col>`,
`bfs-prev`/`bfs-next`, `bfs-preview-name`, `bfs-before`/`bfs-after`, `bfs-view-side`/`bfs-view-slider`,
`bfs-override-<rule>`, `bfs-save-target`, `bfs-naming-mode`, `bfs-suffix`, `bfs-include-report`, `bfs-save`,
`bfs-banner`, `bfs-confirm-close`, `bfs-apply-drawing`, `bfs-edit-<col>`, `bfs-reset-<col>`, `bfs-inplace`, `bfs-unreviewed-note`, `bfs-overwrite-prompt`, `bfs-overwrite-confirm`.
