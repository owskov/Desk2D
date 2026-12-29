import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ALL_LINETYPES,
  AppLanguage,
  CAD_SWATCH_PALETTE,
  CadDocument,
  Layer,
  LinetypeName,
  lineweightChoices,
  findTableName,
  sameTableName,
  isValidTableName,
  xrefLayerGroups,
  type XrefLayerPatch,
} from '@core/index';
import { XrefLayerGroups } from './XrefLayerGroups';
import { CadIcon } from './CadIcons';
import { useUiI18n } from './UiLanguageContext';
import { linetypeOptionText, OWN_LINETYPE_VALUE } from './LinetypePicker';
import { linetypeOwnName } from '@core/linetypeChoice';
import { trFmt } from '@core/i18n';
import { filterByLayerName } from '@core/layerFilter';
import { dockCloseTitle } from './dockCloseTitle';

interface LayerManagerProps {
  doc: CadDocument;
  uiLang?: AppLanguage;
  layerStatesExpanded?: boolean;
  onToggleLayerStates?: () => void;
  onSaveLayerState?: (name: string) => void;
  onRestoreLayerState?: (id: string) => void;
  onDeleteLayerState?: (id: string) => void;
  onSetCurrentLayer: (name: string) => void;
  onAddLayer: (layer: Layer) => void;
  onUpdateLayer: (name: string, patch: Partial<Layer>) => void;
  onDeleteLayer: (name: string) => void;
  onIsolateLayer: (name: string) => void;
  onShowAllLayers: () => void;
  /** xref-lag-i-laglisten-01: the host's settings of an Xref layer (`x|A`). Without it the Xref layers are not listed. */
  onUpdateXrefLayer?: (xrefName: string, source: string, patch: XrefLayerPatch) => void;
  onClose: () => void;
  /** Screen edge the panel is docked on (default right). */
  dockSide?: 'left' | 'right';
  /** Auto-hide panel slid out over the canvas from its edge tab. */
  dockFlyout?: boolean;
  /** Pin / move-side buttons rendered in the header before the close button. */
  dockControls?: React.ReactNode;
}

export const LayerManager: React.FC<LayerManagerProps> = React.memo(({
  doc,
  uiLang = 'en',
  layerStatesExpanded = false,
  onToggleLayerStates,
  onSaveLayerState,
  onRestoreLayerState,
  onDeleteLayerState,
  onSetCurrentLayer,
  onAddLayer,
  onUpdateLayer,
  onDeleteLayer,
  onIsolateLayer,
  onShowAllLayers,
  onUpdateXrefLayer,
  onClose,
  dockSide = 'right',
  dockFlyout = false,
  dockControls,
}) => {
  const { tr } = useUiI18n();
  const [layerFilter, setLayerFilter] = useState('');
  const [newName, setNewName] = useState('');
  const [addError, setAddError] = useState('');
  // The layer the user just added or clicked. Marking never changes the current layer (nyt-lag-aktuelt-01).
  const [marked, setMarked] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const addInputRef = useRef<HTMLInputElement>(null);
  const layerStates = doc.layerStates ?? [];
  const current = doc.layers.find((layer) => sameTableName(layer.name, doc.currentLayer));
  const [lsName, setLsName] = useState(`State_${layerStates.length + 1}`);
  const [localStatesOpen, setLocalStatesOpen] = useState(false);
  const statesOpen = onToggleLayerStates ? layerStatesExpanded : localStatesOpen;
  const toggleStates = onToggleLayerStates ?? (() => setLocalStatesOpen((v) => !v));

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    // The name is kept as typed ("Walls"). A name that exists in any letter case is refused with a message.
    const clean = newName.trim() || `LAYER_${doc.layers.length}`;
    const existing = findTableName(doc.layers.map((l) => l.name), clean);
    if (existing !== undefined) {
      setAddError(trFmt('Layer "{name}" already exists.', { name: existing }, uiLang));
      return;
    }
    if (!isValidTableName(clean)) {
      setAddError(tr('A name cannot start with * or contain < > / \\ " : ; ? * | , = or `.'));
      return;
    }
    setAddError('');
    const color = CAD_SWATCH_PALETTE[doc.layers.length % CAD_SWATCH_PALETTE.length].hex;
    onAddLayer({
      name: clean,
      color,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    setLayerFilter('');
    setNewName('');
    // Hand focus back to the command line after creating a layer so typing the next CAD command works immediately.
    const cli = document.querySelector<HTMLElement>('[data-testid="cli-input"]');
    if (cli) cli.focus({ preventScroll: true });
    else addInputRef.current?.blur();
    setMarked(clean);
  };

  useEffect(() => {
    if (!marked) return;
    const cards = panelRef.current?.querySelectorAll<HTMLElement>('.layer-card[data-layer-name]') ?? [];
    Array.from(cards).find((el) => el.dataset.layerName === marked)?.scrollIntoView?.({ block: 'nearest' });
  }, [marked, doc.layers]);

  const countByLayer = useMemo(() => {
    const map = new Map<string, number>();
    // Match the model count in StatusBar. A block reference counts once,
    // just like an xref. Layer deletion still checks all nested uses separately.
    for (const entity of doc.entities) {
      const key = entity.layer.toLowerCase();
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [doc.entities]);

  return (
    <aside
      ref={panelRef}
      className={`cad-dock-panel ${dockSide}-dock layers-dock${dockFlyout ? ' dock-flyout' : ''}`}
      data-testid="layer-manager"
      data-side-panel="layers"
      aria-label={tr("Layers")}
      tabIndex={-1}
    >
      <div className="dock-header">
        <span className="dock-title">{tr("Layer Properties Manager")}</span>
        <div className="dock-header-actions">
          {dockControls}
          <button
            type="button"
            className="dock-close"
            onClick={onClose}
            title={dockCloseTitle(tr("Layers"), uiLang)}
            aria-label={tr("Close Layers")}
          >
            ✕
          </button>
        </div>
      </div>

      {current && (!current.visible || current.frozen) && (
        <div className="layer-hidden-notice" role="status">
          <span>{tr('New objects on this hidden layer will not be visible.')}</span>
          <button type="button" className="mini-btn" data-testid="show-current-layer"
            onClick={() => onUpdateLayer(current.name, { visible: true, frozen: false })}>
            {tr('Show layer')}
          </button>
        </div>
      )}
      <div className="dock-body">
        <div className="layer-current-line">
          {tr("Current layer")}: <strong data-testid="layer-current-name">{doc.currentLayer}</strong>
        </div>
        {onSaveLayerState && (
          <div className="layer-states-collapsible" data-testid="layer-states-section">
            <button
              type="button"
              className={`layer-states-toggle${statesOpen ? ' open' : ''}`}
              aria-expanded={statesOpen}
              data-testid="layer-states-toggle"
              onClick={toggleStates}
            >
              <span>{statesOpen ? '▾' : '▸'} {tr("Layer States")}</span>
              <span className="layer-states-count">{layerStates.length}</span>
            </button>
            {statesOpen && (
              <div className="layer-states-body">
                <form
                  className="layer-states-save-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const clean = lsName.trim() || `State_${layerStates.length + 1}`;
                    onSaveLayerState(clean);
                    setLsName(`State_${layerStates.length + 2}`);
                    const active = document.activeElement;
                    if (active instanceof HTMLElement && e.currentTarget.contains(active)) {
                      const cli = document.querySelector<HTMLElement>('[data-testid="cli-input"]');
                      if (cli) cli.focus({ preventScroll: true });
                      else active.blur();
                    }
                  }}
                >
                  <input
                    type="text"
                    data-testid="layer-state-name-input"
                    value={lsName}
                    onChange={(e) => setLsName(e.target.value)}
                    placeholder={tr("Snapshot name…")}
                  />
                  <button type="submit" className="mini-btn accent" data-testid="layer-state-save-btn">
                    {tr("+ Save")}
                  </button>
                </form>
                {layerStates.length === 0 ? (
                  <div className="layer-states-empty">
                    {tr("Save a snapshot of layer visibility/freeze/lock and restore it in one click.")}
                  </div>
                ) : (
                  <div className="layer-states-list">
                    {layerStates.map((ls) => (
                      <div key={ls.id} className="layer-state-row" data-testid={`layer-state-${ls.name}`}>
                        <div className="layer-state-meta">
                          <strong>{ls.name}</strong>
                          <span>{ls.layers.length} {tr("layers")}</span>
                        </div>
                        <div className="layer-state-actions">
                          {onRestoreLayerState && (
                            <button
                              type="button"
                              className="mini-btn accent"
                              data-testid="layer-state-restore-btn"
                              onClick={() => onRestoreLayerState(ls.id)}
                            >
                              {tr("Restore")}
                            </button>
                          )}
                          {onDeleteLayerState && (
                            <button
                              type="button"
                              className="mini-btn"
                              aria-label={trFmt("Delete {v0}", { v0: ls.name }, uiLang)}
                              onClick={() => onDeleteLayerState(ls.id)}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <form className="layer-add-form" onSubmit={handleCreate}>
          <input
            ref={addInputRef}
            type="text"
            data-testid="layer-add-input"
            aria-label={tr("New layer name...")}
            placeholder={tr("New layer name...")}
            value={newName}
            aria-invalid={addError ? true : undefined}
            aria-describedby={addError ? 'layer-add-error' : undefined}
            onChange={(e) => {
              setNewName(e.target.value);
              setAddError('');
            }}
          />
          <button type="submit" data-testid="layer-add-btn" className="mini-btn accent">{tr("+ Add")}</button>
          <button type="button" className="mini-btn" onClick={onShowAllLayers} title={tr("Turn On & Thaw All Layers")}>
            {tr("All On")}
          </button>
        </form>
        {addError && (
          <p id="layer-add-error" role="alert" className="prop-hint" data-testid="layer-add-error" style={{ color: 'var(--red)', margin: '4px 0' }}>
            {addError}
          </p>
        )}

        {(doc.layers.length > 6 || layerFilter || (onUpdateXrefLayer && xrefLayerGroups(doc).length > 0)) && (
          <input type="search" className="layer-filter" value={layerFilter}
            aria-label={tr("Filter layers")} placeholder={tr("Filter layers…")}
            title={tr("Begins with the text. * stands for any characters, ? for one character.")}
            data-testid="layer-filter"
            onChange={(e) => setLayerFilter(e.currentTarget.value)} />
        )}
        <div className="layer-list">
          {filterByLayerName(doc.layers, layerFilter, (layer) => layer.name).map((layer) => {
            const isCurrent = current === layer;
            const count = countByLayer.get(layer.name.toLowerCase()) ?? 0;
            return (
              <div key={layer.name} data-layer-name={layer.name}
                className={`layer-card ${isCurrent ? 'current' : ''}${marked === layer.name ? ' marked' : ''}`}>
                <div className="layer-card-top">
                  <button
                    type="button"
                    className={`layer-cur-btn ${isCurrent ? 'active' : ''}`}
                    aria-pressed={isCurrent}
                    aria-label={trFmt('Set layer {v0} as current', { v0: layer.name }, uiLang)}
                    onClick={() => onSetCurrentLayer(layer.name)}
                    title={tr("Set as Current Layer")}
                  >
                    <span aria-hidden="true">{isCurrent ? '✓' : '○'}</span>
                  </button>

                  <input
                    type="color"
                    className="layer-color-input"
                    aria-label={trFmt('Color for layer {v0}', { v0: layer.name }, uiLang)}
                    value={layer.color}
                    onChange={(e) => onUpdateLayer(layer.name, { color: e.target.value })}
                    title={tr("Layer Color")}
                  />

                  <button
                    type="button"
                    className="layer-name"
                    onClick={() => setMarked(layer.name)}
                    onDoubleClick={() => onSetCurrentLayer(layer.name)}
                    title={layer.description || layer.name}
                  >
                    {layer.name}
                  </button>

                  <span className="layer-count" title={tr('Model objects on this layer · each insert counts once')}>{count}</span>

                  <div className="layer-toggles">
                    <button
                      type="button"
                      className={`ltog ${layer.visible ? 'on' : 'off'}`}
                      aria-pressed={layer.visible}
                      aria-label={trFmt(layer.visible ? 'Hide layer {v0}' : 'Show layer {v0}', { v0: layer.name }, uiLang)}
                      onClick={() => onUpdateLayer(layer.name, { visible: !layer.visible })}
                      title={layer.visible ? tr('Hide Layer (On)') : tr('Show Layer (Off)')}
                    >
                      <span aria-hidden="true">☀</span>
                    </button>
                    <button
                      type="button"
                      className={`ltog ${layer.frozen ? 'frozen' : ''}`}
                      aria-pressed={layer.frozen}
                      aria-label={trFmt(layer.frozen ? 'Thaw layer {v0}' : 'Freeze layer {v0}', { v0: layer.name }, uiLang)}
                      onClick={() => onUpdateLayer(layer.name, { frozen: !layer.frozen })}
                      title={layer.frozen ? tr('Thaw Layer') : tr('Freeze Layer')}
                    >
                      <span aria-hidden="true">❄</span>
                    </button>
                    <button
                      type="button"
                      className={`ltog ${layer.locked ? 'locked' : ''}`}
                      aria-pressed={layer.locked}
                      aria-label={trFmt(layer.locked ? 'Unlock layer {v0}' : 'Lock layer {v0}', { v0: layer.name }, uiLang)}
                      onClick={() => onUpdateLayer(layer.name, { locked: !layer.locked })}
                      title={layer.locked ? tr('Unlock Layer') : tr('Lock Layer')}
                    >
                      <CadIcon name={layer.locked ? 'LAYLCK' : 'LAYULK'} size={14} />
                    </button>
                    <button
                      type="button"
                      className="ltog"
                      aria-label={trFmt('Isolate layer {v0}', { v0: layer.name }, uiLang)}
                      onClick={() => onIsolateLayer(layer.name)}
                      title={tr("Isolate Only This Layer")}
                    >
                      <span aria-hidden="true">◎</span>
                    </button>
                    {layer.name !== '0' && (
                      <button
                        type="button"
                        className="ltog danger"
                        aria-label={trFmt('Delete layer {v0}', { v0: layer.name }, uiLang)}
                        onClick={() => onDeleteLayer(layer.name)}
                        title={tr("Delete layer (asks first when it has objects)")}
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="layer-card-meta layer-plot-row">
                  {(() => {
                    // Translated names with the code; a file's own name (FENCELINE1) shows as it is (stregtype-indgang-01 d).
                    const own = linetypeOwnName(layer.linetype, layer.linetypeName, doc.settings);
                    return (
                      <select
                        aria-label={trFmt('Linetype for layer {v0}', { v0: layer.name }, uiLang)}
                        value={own ? OWN_LINETYPE_VALUE + own : layer.linetype}
                        onChange={(e) => {
                          if (e.target.value.startsWith(OWN_LINETYPE_VALUE)) return;
                          onUpdateLayer(layer.name, { linetype: e.target.value as Exclude<LinetypeName, 'BYLAYER'>, linetypeName: undefined });
                        }}
                        title={`${tr("Layer Linetype")}: ${own ?? linetypeOptionText(tr, layer.linetype)}`}
                        data-testid="layer-linetype-select"
                      >
                        {own && <option value={OWN_LINETYPE_VALUE + own}>{own}</option>}
                        {ALL_LINETYPES.map((lt) => (
                          <option key={lt} value={lt}>{linetypeOptionText(tr, lt)}</option>
                        ))}
                      </select>
                    );
                  })()}
                  <select
                    aria-label={trFmt('Lineweight for layer {v0}', { v0: layer.name }, uiLang)}
                    value={layer.lineweight}
                    onChange={(e) => onUpdateLayer(layer.name, { lineweight: parseFloat(e.target.value), lineweightDefault: undefined })}
                    title={tr("Layer Lineweight")}
                  >
                    {lineweightChoices(layer.lineweight).map((w) => (
                      <option key={w} value={w}>{w.toFixed(2)} mm</option>
                    ))}
                  </select>
                  <label className="print-check" title={tr("Plot / Print this layer to PDF")}>
                    <input
                      type="checkbox"
                      aria-label={trFmt('Plot layer {v0}', { v0: layer.name }, uiLang)}
                      checked={layer.printable}
                      onChange={(e) => onUpdateLayer(layer.name, { printable: e.target.checked })}
                    />
                    {tr("Plot")}
                  </label>
                  {doc.plotStyleMode === 'stb' && (doc.stbTable?.length ?? 0) > 0 && (
                    <select
                      value={layer.plotStyleName ?? ''}
                      onChange={(e) => onUpdateLayer(layer.name, { plotStyleName: e.target.value || undefined })}
                      title={tr("Named Plot Style (.STB)")}
                      aria-label={trFmt('Plot style for layer {v0}', { v0: layer.name }, uiLang)}
                    >
                      <option value="">{tr("Normal (.STB)")}</option>
                      {(doc.stbTable ?? []).map((st) => (
                        <option key={st.name} value={st.name}>{st.name}</option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {onUpdateXrefLayer && <XrefLayerGroups doc={doc} uiLang={uiLang} filter={layerFilter} onUpdateXrefLayer={onUpdateXrefLayer} />}
      </div>
    </aside>
  );
});
