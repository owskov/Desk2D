# BatchFileStudio — shared batch-file UI

One batch experience for every Desk2D operation that processes many files (DXF laser cleanup,
engrave filename/text, …). Do **not** build a second list/preview/save UI — plug an operation in here.

- UI: `src/components/batch/BatchFileStudio.tsx`
- Pure model (Vitest-covered): `src/libs/batch/batchModel.ts`
- Reference operation: `src/components/LaserCleanupDialog.tsx` (`LASERCLEAN`)

## What the studio gives you

- Add files (`+ Add Files…`), a whole folder (`+ Add Folder…`), or drag & drop files/folders; 100+ files are fine.
  Duplicates and unsupported extensions are skipped with a message.
- Advanced list: Save checkbox, #, file, status, **your columns**, warnings, free-text **Note**, remove.
  Click a header to sort (natural order), search box (file/note/warning), filter chips
  (All / To check / Errors / Not reviewed / With note / Excluded).
- Keyboard: ↑/↓, PgUp/PgDn, Home/End browse; Space include/exclude; Enter edits the note (↑/↓ keep
  editing notes row by row); Del removes; Esc closes (asks first when results are unsaved).
- **Before / after** of the selected file — side by side or with a slider — plus Prev/Next buttons.
- Per-file **exceptions**: each rule in `operation.rules` can be forced on/off for one file (re-processes it).
- **Save** writes nothing until pressed: ZIP download (always) or a folder (File System Access API, asks
  before overwriting existing files). Output names = original + suffix (default) or same name.
  Optional report (`<id>-report.csv` + `.json`) with the generic columns + your `reportFields`.
- Optional `applyToDrawing` action for `custom` sources (e.g. the open drawing → one Undo step).

## Operation contract

```ts
const op: BatchOperation<MyResult> = {
  id: 'engrave',                     // used for zip/report names
  title: 'Engrave File Name (Batch)',
  accept: '.dxf', acceptLabel: '.DXF',
  outputExt: '.dxf', defaultSuffix: '_engraved',
  rules: [{ id: 'addName', label: 'Engrave name', defaultOn: true }], // optional per-file exceptions
  configKey: JSON.stringify(settings), // change ⇒ every item is re-processed
  process: async (item) => ({ result, warnings: [] }),  // item.source.file / item.overrides / item.note
  columns: [{ id: 'text', header: 'Text', value: (it) => it.result?.text ?? '' }],
  renderPreview: (item, side) => <svg …/>,              // 'before' | 'after', same viewBox for both
  renderDetails: (item) => <div>…</div>,                // optional
  buildOutput: (item) => ({ fileName: item.fileName, bytes, mimeType: 'application/dxf' }),
  reportFields: (item) => ({ engraved: item.result?.text ?? '' }),  // optional
  reportMeta: () => ({ settings }),                       // optional
  settingsPanel: <MySettings />,                          // optional global settings
};
<BatchFileStudio operation={op} initialSources={[]} onClose={…} onDownload={(blob, name) => …} onLog={…} />
```

`buildOutput` may return any file name — the studio replaces it with the user's naming choice
(`buildBatchOutputFileName` + `uniquifyBatchFileNames`). Keep `process` pure and fast (it runs one file at a
time and yields to the UI between files).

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
`bfs-banner`, `bfs-confirm-close`, `bfs-apply-drawing`, `bfs-edit-<col>`, `bfs-reset-<col>`, `bfs-inplace`.
