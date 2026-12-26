import { usePanelState } from './panelUndo';
import React, { useMemo, useState } from 'react';
import {
  BlockDefinition,
  CadDocument,
  computeSuperHatchAreas,
  countSelectedHoles,
  DEFAULT_SUPERHATCH_OPTIONS,
  entityFillLoops,
  groupSelectedFillAreas,
  libraryItemForUnits,
  libraryItemInDrawing,
  formatSuperHatchSummary,
  getLastSuperHatchOptions,
  getLastSuperHatchPendingDefs,
  isEntityLocked,
  makeSuperHatchItemBlock,
  searchSymbolLibrary,
  setLastSuperHatchOptions,
  superHatchItemSize,
  resolveSuperHatchItemGeometry,
  superHatchMaterialListTsv,
  SuperHatchOptions,
} from '@core/index';
import type { Point2D } from '@geom/index';
import { SymbolSvgPreview } from './SymbolPreview';
import { NumberInput } from './NumberInput';
import './SuperHatchDialog.css';
import { useUiI18n } from './UiLanguageContext';

type Source = 'drawing' | 'library' | 'selection';

export interface SuperHatchDialogProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  /** `item:<blockName>` preselects a freshly made item. `resume` restores the current fill choices. */
  initialTab?: string;
  onClose: () => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
  onSelectIds: (ids: Set<string>) => void;
  /** Continue on canvas: click inside areas to fill. */
  onStartFill: (opts: SuperHatchOptions, pending: Record<string, BlockDefinition>) => void;
  /** Continue on canvas: pick the geometry that becomes the item. */
  onStartPickItem: () => void;
  /** Fill the selected closed shapes now (no canvas step): one entry per area (outer + holes). */
  onFillSelected: (opts: SuperHatchOptions, pending: Record<string, BlockDefinition>, areas: Point2D[][][]) => void;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/**
 * SuperHatch (SUPERHATCH): pick any item — a block in the drawing, a symbol from the library, or
 * geometry on the canvas — then the pattern, spacing and edge rule, and see the material list.
 */
export const SuperHatchDialog: React.FC<SuperHatchDialogProps> = ({
  doc,
  selectedIds,
  initialTab,
  onClose,
  onCommitDoc,
  onLog,
  onSelectIds,
  onStartFill,
  onStartPickItem,
  onFillSelected,
}) => {
  const { tr } = useUiI18n();
  const units = doc.settings.units;
  const last = getLastSuperHatchOptions();
  const lastPending = getLastSuperHatchPendingDefs(units);
  const madeItem = initialTab?.startsWith('item:') ? initialTab.slice(5) : null;

  const drawingBlocks = useMemo(
    () => Object.values(doc.blocks).filter((b) => !b.name.startsWith('*') && b.entities.length > 0),
    [doc.blocks],
  );

  // Closed shapes in the current selection → "Fill the N selected areas" (noun-first). A selected shape
  // inside another selected shape is its hole; the live count and the fill use the same grouping.
  const selectedShapes = useMemo(
    () =>
      doc.entities.filter(
        (e) =>
          selectedIds.has(e.id) &&
          e.type !== 'insert' &&
          e.type !== 'hatch' &&
          e.type !== 'gradient' &&
          !isEntityLocked(e, doc) &&
          entityFillLoops(e) !== null,
      ),
    [doc, selectedIds],
  );
  const selectedAreas = useMemo(() => groupSelectedFillAreas(selectedShapes), [selectedShapes]);
  const holeCount = useMemo(() => countSelectedHoles(selectedShapes, selectedAreas), [selectedShapes, selectedAreas]);
  const selectedOther = selectedIds.size - selectedShapes.length;

  const [pending, setPending] = useState<Record<string, BlockDefinition>>(() => initialTab === 'resume' ? { ...lastPending } : {});
  const allBlocks = useMemo(() => ({ ...pending, ...doc.blocks }), [pending, doc.blocks]);

  const [items, setItems] = usePanelState<string[]>(() => {
    if (madeItem) return [madeItem];
    if (initialTab === 'resume') return (last?.items ?? []).filter((name) => doc.blocks[name] || lastPending[name]);
    return [];
  });
  const [source, setSource] = usePanelState<Source>(() =>
    initialTab === 'resume' && items.some((name) => !doc.blocks[name]) ? 'library'
      : madeItem || drawingBlocks.length > 0 ? 'drawing' : selectedOther > 0 ? 'selection' : 'library',
  );
  const [query, setQuery] = useState('');

  const base = last ?? { ...DEFAULT_SUPERHATCH_OPTIONS, items: [] };
  const [spacingMode, setSpacingMode] = usePanelState(base.spacingMode);
  const [spacingX, setSpacingX] = usePanelState(base.spacingX);
  const [spacingY, setSpacingY] = usePanelState(base.spacingY);
  const [linked, setLinked] = usePanelState(base.spacingX === base.spacingY);
  const [pattern, setPattern] = usePanelState(base.pattern);
  const [angleDeg, setAngleDeg] = usePanelState(base.angleDeg);
  const [edge, setEdge] = usePanelState(base.edge);
  const [align, setAlign] = usePanelState(base.align);
  const [mix, setMix] = usePanelState(base.mix);
  const [randomRotation, setRandomRotation] = usePanelState(Boolean(base.randomRotation));
  const [copied, setCopied] = useState(false);

  const opts: SuperHatchOptions = {
    items,
    mix,
    spacingMode,
    spacingX: Math.max(0, spacingX || 0),
    spacingY: Math.max(0, (linked ? spacingX : spacingY) || 0),
    pattern,
    angleDeg: angleDeg || 0,
    edge,
    align,
    randomRotation: randomRotation && edge !== 'cut',
    seed: base.seed ?? 1,
  };
  const usedPending = useMemo(() => {
    const out: Record<string, BlockDefinition> = {};
    for (const n of items) if (!doc.blocks[n] && pending[n]) out[n] = pending[n];
    return out;
  }, [items, pending, doc.blocks]);

  // The engine lays items out on the largest width/height of the chosen items: use the same here.
  const firstSize = useMemo(() => {
    const sizes = items.filter((n) => allBlocks[n]).map((n) => superHatchItemSize(doc, allBlocks, n));
    if (sizes.length === 0) return null;
    return { width: Math.max(...sizes.map((z) => z.width)), height: Math.max(...sizes.map((z) => z.height)) };
  }, [doc, allBlocks, items]);
  // Centre-to-centre needs a positive distance; joint spacing is always valid.
  const spacingError =
    spacingMode === 'center' && (!(spacingX > 0) || (!linked && !(spacingY > 0)))
      ? 'Enter a centre-to-centre distance greater than 0.'
      : null;

  // Live material list for the selected shapes (the area the user will most likely fill).
  const liveStats = useMemo(() => {
    if (items.length === 0 || selectedAreas.length === 0 || spacingError) return null;
    return computeSuperHatchAreas(doc, selectedAreas, opts, allBlocks);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, selectedAreas, allBlocks, spacingError, JSON.stringify(opts)]);

  // Library symbols are drawn in millimetres: show and use them at true size in this drawing's units.
  const libraryResults = useMemo(
    () =>
      source === 'library'
        ? searchSymbolLibrary(query, 'All', doc.paletteFolders)
            .slice(0, 60)
            .map((s) => ({ ...s, block: libraryItemInDrawing(doc.blocks, libraryItemForUnits(s.block, units)) }))
        : [],
    [source, query, doc.paletteFolders, units, doc.blocks],
  );
  const filteredDrawing = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? drawingBlocks.filter((b) => b.name.toLowerCase().includes(q) || (b.description ?? '').toLowerCase().includes(q)) : drawingBlocks;
  }, [drawingBlocks, query]);

  const choose = (name: string, def: BlockDefinition | null, additive: boolean) => {
    if (def && !doc.blocks[name]) setPending((p) => ({ ...p, [name]: def }));
    setItems((cur) => {
      if (!additive) return [name];
      return cur.includes(name) ? (cur.length > 1 ? cur.filter((n) => n !== name) : cur) : [...cur, name];
    });
  };

  // Card size and thumbnail per definition, computed once (not on every keystroke). Nested blocks are
  // shown with their resolved geometry so their thumbnail is never blank.
  const cardCache = useMemo(() => new WeakMap<BlockDefinition, { size: { width: number; height: number }; preview: BlockDefinition }>(), [doc.blocks]);
  const cardInfo = (name: string, def: BlockDefinition) => {
    const hit = cardCache.get(def);
    if (hit) return hit;
    const blocks = doc.blocks[name] === def ? doc.blocks : { ...doc.blocks, [name]: def };
    const size = superHatchItemSize(doc, blocks, name);
    const preview = def.entities.some((e) => e.type === 'insert')
      ? { ...def, entities: resolveSuperHatchItemGeometry(doc, blocks, name) }
      : def;
    const info = { size, preview };
    cardCache.set(def, info);
    return info;
  };

  const remember = () => setLastSuperHatchOptions(opts, usedPending, units);

  const useSelectionAsItem = () => {
    const made = makeSuperHatchItemBlock(doc, selectedIds);
    if (!made) return;
    onCommitDoc((d) => ({ ...d, blocks: { ...d.blocks, [made.name]: made.def } }), true);
    onSelectIds(new Set());
    setItems([made.name]);
    setSource('drawing');
    setQuery(''); // the new item card must not be hidden by an old search
    onLog([
      `SUPERHATCH: Made item "${made.name}" (${fmt(made.width)} × ${fmt(made.height)} ${units}) from ${made.count} selected object(s); the originals stay in place.`,
    ]);
  };

  const card = (name: string, def: BlockDefinition, label: string, sub?: string) => {
    const { size, preview } = cardInfo(name, def);
    const active = items.includes(name);
    return (
      <button
        type="button"
        key={`${source}:${name}`}
        className={`sh-card${active ? ' active' : ''}`}
        data-testid="sh-card"
        aria-pressed={active}
        title={`${label} — ${fmt(size.width)} × ${fmt(size.height)} ${units}. Click to use; Ctrl+click to mix with other items.`}
        onClick={(e) => choose(name, source === 'library' ? def : null, e.ctrlKey || e.metaKey || e.shiftKey)}
      >
        <SymbolSvgPreview block={preview} height={56} />
        <span className="sh-card-name">{label}</span>
        <span className="sh-card-size">
          {fmt(size.width)} × {fmt(size.height)} {units}
          {sub ? ` · ${sub}` : ''}
        </span>
      </button>
    );
  };

  const spacingLabel = spacingMode === 'joint' ? 'Joint (gap between items)' : 'Centre-to-centre distance';
  const canFill = items.length > 0 && !spacingError;
  const canFillSelected = canFill && Boolean(liveStats) && !liveStats?.error;
  const switchSpacingMode = (mode: 'joint' | 'center') => {
    if (mode === spacingMode) return;
    // Keep the layout: 50 cm tile + 10 cm joint ⇄ 60 cm centre-to-centre.
    const w = firstSize?.width ?? 0;
    const h = firstSize?.height ?? 0;
    const y = linked ? spacingX : spacingY;
    const nx = mode === 'center' ? Math.max(0, spacingX || 0) + w : Math.max(0, (spacingX || 0) - w);
    const ny = mode === 'center' ? Math.max(0, y || 0) + h : Math.max(0, (y || 0) - h);
    setSpacingX(+nx.toFixed(6));
    setSpacingY(+ny.toFixed(6));
    // A rectangular item has different pitches across and along the rows: show both fields.
    if (Math.abs(nx - ny) > 1e-6) setLinked(false);
    setSpacingMode(mode);
  };
  const summary = liveStats && !liveStats.error ? formatSuperHatchSummary(liveStats.stats, units) : null;

  return (
    <>
      <div className="modal-header">
        <h3>{tr("SuperHatch — fill an area with items (SUPERHATCH)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body sh-body">
        <section className="sh-items" aria-label={tr("Item to fill with")}>
          <div className="modal-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={source === 'drawing'} className={source === 'drawing' ? 'active' : ''} onClick={() => setSource('drawing')}>
              {tr("Blocks in drawing (")}{drawingBlocks.length})
            </button>
            <button type="button" role="tab" data-testid="sh-tab-library" aria-selected={source === 'library'} className={source === 'library' ? 'active' : ''} onClick={() => setSource('library')}>
              {tr("Symbol library")}
            </button>
            <button type="button" role="tab" data-testid="sh-tab-own" aria-selected={source === 'selection'} className={source === 'selection' ? 'active' : ''} onClick={() => setSource('selection')}>
              {tr("Your own geometry")}
            </button>
          </div>
          {source !== 'selection' && (
            <input
              type="search"
              className="sh-search"
              data-testid="sh-search"
              placeholder={source === 'library' ? 'Search symbols (e.g. plant, tree, chair)…' : 'Search blocks…'}
              value={query}
              aria-label={tr("Search items")}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          {source === 'drawing' && (
            <div className="sh-grid">
              {filteredDrawing.map((b) => card(b.name, b, b.name))}
              {drawingBlocks.length > 0 && filteredDrawing.length === 0 && <p className="prop-hint sh-empty">{tr("No blocks match “")}{query}”.</p>}
              {drawingBlocks.length === 0 && (
                <p className="prop-hint sh-empty">
                  {tr("No blocks in this drawing yet. Use a symbol from the library, or draw the item yourself and pick it.")}
                  <span className="sh-empty-actions">
                    <button type="button" className="btn-secondary" onClick={() => setSource('library')}>{tr("Browse Symbol Library →")}</button>
                    <button type="button" className="btn-secondary" onClick={() => { remember(); onStartPickItem(); }}>{tr("Pick Objects on Canvas →")}</button>
                  </span>
                </p>
              )}
            </div>
          )}
          {source === 'library' && (
            <div className="sh-grid">
              {libraryResults.map((s) => card(s.block.name, s.block, s.name, s.category))}
              {libraryResults.length === 0 && <p className="prop-hint sh-empty">{tr("No symbols match “")}{query}”.</p>}
            </div>
          )}
          {source === 'selection' && (
            <div className="sh-own">
              <p className="prop-hint">
                {tr("Draw one item (a tile, a paving stone, a plant…) and use it as the fill item. A block is made automatically; your drawing is not changed.")}
              </p>
              {selectedIds.size > 0 && (
                <button type="button" className="btn-primary" onClick={useSelectionAsItem}>
                  {tr("Use the")} {selectedIds.size} {tr("selected object")}{selectedIds.size === 1 ? '' : 's'} {tr("as the item")}
                </button>
              )}
              <button type="button" className="btn-secondary" onClick={() => { remember(); onStartPickItem(); }}>
                {tr("Pick Objects on Canvas →")}
              </button>
            </div>
          )}
          <p className="prop-hint sh-tip">{tr("Tip: Ctrl+click several items to mix them (e.g. two plant types or two tile colours).")}</p>
        </section>

        <section className="sh-layout" aria-label={tr("Pattern and spacing")}>
          <div className="sh-chosen" aria-live="polite">
            <strong>{tr("Item")}{items.length > 1 ? 's' : ''}:</strong>{' '}
            {items.length === 0 ? <em>{tr("choose one on the left")}</em> : items.join(' + ')}
            {firstSize && (
              <span className="sh-size">
                {' '}
                ({fmt(firstSize.width)} × {fmt(firstSize.height)} {units})
              </span>
            )}
          </div>

          <fieldset className="sh-fieldset">
            <legend>{tr("Spacing (")}{units})</legend>
            <div className="sh-radio-row">
              <label><input type="radio" name="sh-spacing" checked={spacingMode === 'joint'} onChange={() => switchSpacingMode('joint')} /> {tr("Joint (gap)")}</label>
              <label><input type="radio" name="sh-spacing" checked={spacingMode === 'center'} onChange={() => switchSpacingMode('center')} /> {tr("Centre-to-centre")}</label>
            </div>
            <div className="grid-2">
              <label>
                {spacingLabel} {linked ? '' : 'along rows'} ({units})
                <NumberInput data-testid="sh-spacing-x" min={0} step="any" value={spacingX} onChange={(e) => setSpacingX(Number(e.target.value))} onDraftChange={(t) => t.trim() === '' && setSpacingX(0)} />
              </label>
              {!linked && (
                <label>
                  {tr("Across rows (")}{units})
                  <NumberInput min={0} step="any" value={spacingY} onChange={(e) => setSpacingY(Number(e.target.value))} onDraftChange={(t) => t.trim() === '' && setSpacingY(0)} />
                </label>
              )}
            </div>
            <label className="sh-check">
              <input
                type="checkbox"
                checked={linked}
                onChange={(e) => {
                  if (!e.target.checked) setSpacingY(spacingX);
                  setLinked(e.target.checked);
                }}
              />{' '}
              {tr("Same both ways")}
            </label>
            {spacingError && <p className="sh-error" role="alert">{spacingError}</p>}
            {firstSize && !spacingError && (
              <p className="prop-hint">
                {spacingMode === 'joint'
                  ? `Item ${fmt(firstSize.width)} + joint ${fmt(opts.spacingX)} = ${fmt(firstSize.width + opts.spacingX)} ${units} centre-to-centre.`
                  : opts.spacingX < firstSize.width
                    ? `Warning: ${fmt(opts.spacingX)} ${units} is less than the item width (${fmt(firstSize.width)}), so items overlap.`
                    : `Gap between items: ${fmt(opts.spacingX - firstSize.width)} ${units}.`}
              </p>
            )}
          </fieldset>

          <div className="grid-2">
            <label>
              {tr("Pattern")}
              <select value={pattern} onChange={(e) => setPattern(e.target.value as SuperHatchOptions['pattern'])}>
                <option value="grid">{tr("Grid (stack bond)")}</option>
                <option value="running">{tr("Running bond (½ offset)")}</option>
                <option value="third">{tr("⅓ offset bond")}</option>
              </select>
            </label>
            <label>
              {tr("Rotation (°)")}
              <NumberInput angle step={15} value={angleDeg} onChange={(e) => setAngleDeg(Number(e.target.value))} onDraftChange={(t) => t.trim() === '' && setAngleDeg(0)} />
            </label>
            <label>
              {tr("At the edge")}
              <select value={edge} onChange={(e) => setEdge(e.target.value as SuperHatchOptions['edge'])}>
                <option value="cut">{tr("Cut at edge (tiles)")}</option>
                <option value="whole">{tr("Only whole items")}</option>
                <option value="center">{tr("Centre inside (plants)")}</option>
              </select>
            </label>
            <label>
              {tr("Start from")}
              <select value={align} onChange={(e) => setAlign(e.target.value as SuperHatchOptions['align'])}>
                <option value="corner">{tr("Lower-left corner of the area")}</option>
                <option value="center">{tr("Centre of the area")}</option>
              </select>
            </label>
            {items.length > 1 && (
              <label>
                {tr("Mix")}
                <select value={mix} onChange={(e) => setMix(e.target.value as SuperHatchOptions['mix'])}>
                  <option value="alternate">{tr("Alternate")}</option>
                  <option value="random">{tr("Random")}</option>
                </select>
              </label>
            )}
            {edge !== 'cut' && (
              <label className="sh-check">
                <input type="checkbox" checked={randomRotation} onChange={(e) => setRandomRotation(e.target.checked)} /> {tr("Random rotation (natural look)")}
              </label>
            )}
          </div>

          {selectedAreas.length > 0 && (
            <div className="sh-result" data-testid="sh-result" aria-live="polite">
              <strong>
                {tr("Result for the")} {selectedAreas.length} {tr("selected area")}{selectedAreas.length === 1 ? '' : 's'}
                {holeCount > 0 ? ` (${holeCount} selected shape${holeCount === 1 ? '' : 's'} inside used as hole${holeCount === 1 ? '' : 's'})` : ''}:
              </strong>{' '}
              {liveStats?.error ? <span className="sh-error">{liveStats.error}</span> : summary ?? (spacingError ? spacingError : '—')}
              {liveStats && !liveStats.error && (
                <button
                  type="button"
                  className="btn-secondary sh-copy"
                  onClick={() => {
                    void navigator.clipboard?.writeText(superHatchMaterialListTsv(liveStats.stats, units)).then(
                      () => setCopied(true),
                      () => setCopied(false),
                    );
                  }}
                >
                  {copied ? 'Copied ✓' : 'Copy material list'}
                </button>
              )}
            </div>
          )}
        </section>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
        {items.length === 0 && (
          <button type="button" className="btn-secondary" onClick={() => { remember(); onStartPickItem(); }}>
            {tr("Pick Objects on Canvas →")}
          </button>
        )}
        {selectedAreas.length > 0 && (
          <button
            type="button"
            className="btn-primary"
            data-testid="sh-fill-selected"
            disabled={!canFillSelected}
            title={canFillSelected ? 'Fill the selected areas now' : liveStats?.error ?? spacingError ?? 'Choose an item first'}
            onClick={() => {
              remember();
              onFillSelected(opts, usedPending, selectedAreas);
            }}
          >
            {tr("Fill")} {selectedAreas.length} {tr("selected area")}{selectedAreas.length === 1 ? '' : 's'}
          </button>
        )}
        <button
          type="button"
          className={selectedAreas.length > 0 ? 'btn-secondary' : 'btn-primary'}
          data-testid="sh-fill-canvas"
          disabled={!canFill}
          title={canFill ? 'Close this dialog and click inside areas on the drawing (holes inside are found automatically)' : spacingError ?? 'Choose an item first'}
          onClick={() => {
            remember();
            onStartFill(opts, usedPending);
          }}
        >
          {tr("Click Areas on Canvas →")}
        </button>
      </div>
    </>
  );
};
