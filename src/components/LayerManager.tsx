import React, { useMemo, useState } from 'react';
import {
  ALL_LINETYPES,
  AppLanguage,
  CAD_SWATCH_PALETTE,
  CadDocument,
  Layer,
  LinetypeName,
  STANDARD_LINEWEIGHTS,
} from '@core/index';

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
  onClose,
  dockSide = 'right',
  dockFlyout = false,
  dockControls,
}) => {
  const [newName, setNewName] = useState('');
  const layerStates = doc.layerStates ?? [];
  const [lsName, setLsName] = useState(`State_${layerStates.length + 1}`);
  const [localStatesOpen, setLocalStatesOpen] = useState(false);
  const statesOpen = onToggleLayerStates ? layerStatesExpanded : localStatesOpen;
  const toggleStates = onToggleLayerStates ?? (() => setLocalStatesOpen((v) => !v));
  const da = uiLang === 'da';

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newName.trim().toUpperCase() || `LAYER_${doc.layers.length}`;
    if (doc.layers.some((l) => l.name.toLowerCase() === clean.toLowerCase())) return;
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
    setNewName('');
  };

  const countByLayer = useMemo(() => {
    const map = new Map<string, number>();
    const addRef = (layerName: string | undefined) => {
      if (!layerName) return;
      const key = layerName.toLowerCase();
      map.set(key, (map.get(key) ?? 0) + 1);
    };
    const walkEntity = (ent: CadDocument['entities'][number], depth = 0) => {
      if (depth > 12) return;
      addRef(ent.layer);
      if (ent.type === 'insert' && ent.attributeOverrides) {
        for (const ov of Object.values(ent.attributeOverrides)) {
          if (ov?.layer) addRef(ov.layer);
        }
      } else if (ent.type === 'xref') {
        for (const ch of ent.entities) walkEntity(ch, depth + 1);
      }
    };
    for (const ent of doc.entities) walkEntity(ent);
    for (const layout of doc.layouts) {
      for (const ent of layout.paperEntities ?? []) walkEntity(ent);
    }
    for (const blk of Object.values(doc.blocks)) {
      for (const ad of blk.attDefs ?? []) {
        if (ad.layer) addRef(ad.layer);
      }
      for (const ent of blk.entities) walkEntity(ent);
    }
    for (const trace of doc.traces ?? []) {
      for (const ent of trace.entities) walkEntity(ent);
    }
    return map;
  }, [doc.entities, doc.layouts, doc.blocks, doc.traces]);

  return (
    <aside
      className={`cad-dock-panel ${dockSide}-dock layers-dock${dockFlyout ? ' dock-flyout' : ''}`}
      data-testid="layer-manager"
      data-side-panel="layers"
      aria-label={uiLang === 'da' ? 'Lag' : 'Layers'}
      tabIndex={-1}
    >
      <div className="dock-header">
        <span className="dock-title">Layer Properties Manager</span>
        <div className="dock-header-actions">
          {dockControls}
          <button
            type="button"
            className="dock-close"
            onClick={onClose}
            title={uiLang === 'da' ? 'Luk Lag — åbn igen fra fanen i kanten' : 'Close Layers'}
            aria-label={uiLang === 'da' ? 'Luk Lag' : 'Close Layers'}
          >
            ✕
          </button>
        </div>
      </div>

      <div className="dock-body">
        {onSaveLayerState && (
          <div className="layer-states-collapsible" data-testid="layer-states-section">
            <button
              type="button"
              className={`layer-states-toggle${statesOpen ? ' open' : ''}`}
              aria-expanded={statesOpen}
              data-testid="layer-states-toggle"
              onClick={toggleStates}
            >
              <span>{statesOpen ? '▾' : '▸'} {da ? 'Lagtilstande' : 'Layer States'}</span>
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
                  }}
                >
                  <input
                    type="text"
                    data-testid="layer-state-name-input"
                    value={lsName}
                    onChange={(e) => setLsName(e.target.value)}
                    placeholder={da ? 'Navn på lagtilstand…' : 'Snapshot name…'}
                  />
                  <button type="submit" className="mini-btn accent" data-testid="layer-state-save-btn">
                    {da ? '+ Gem' : '+ Save'}
                  </button>
                </form>
                {layerStates.length === 0 ? (
                  <div className="layer-states-empty">
                    {da
                      ? 'Gem et øjebliksbillede af tændt/slukket/frosset/låst og gendan senere med ét klik.'
                      : 'Save a snapshot of layer visibility/freeze/lock and restore it in one click.'}
                  </div>
                ) : (
                  <div className="layer-states-list">
                    {layerStates.map((ls) => (
                      <div key={ls.id} className="layer-state-row" data-testid={`layer-state-${ls.name}`}>
                        <div className="layer-state-meta">
                          <strong>{ls.name}</strong>
                          <span>{ls.layers.length} {da ? 'lag' : 'layers'}</span>
                        </div>
                        <div className="layer-state-actions">
                          {onRestoreLayerState && (
                            <button
                              type="button"
                              className="mini-btn accent"
                              data-testid="layer-state-restore-btn"
                              onClick={() => onRestoreLayerState(ls.id)}
                            >
                              {da ? 'Gendan' : 'Restore'}
                            </button>
                          )}
                          {onDeleteLayerState && (
                            <button
                              type="button"
                              className="mini-btn"
                              aria-label={da ? `Slet ${ls.name}` : `Delete ${ls.name}`}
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
            type="text"
            data-testid="layer-add-input"
            placeholder="New layer name..."
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button type="submit" data-testid="layer-add-btn" className="mini-btn accent">+ Add</button>
          <button type="button" className="mini-btn" onClick={onShowAllLayers} title="Turn On & Thaw All Layers">
            All On
          </button>
        </form>

        <div className="layer-list">
          {doc.layers.map((layer) => {
            const isCurrent = doc.currentLayer === layer.name;
            const count = countByLayer.get(layer.name.toLowerCase()) ?? 0;
            return (
              <div key={layer.name} className={`layer-card ${isCurrent ? 'current' : ''}`}>
                <div className="layer-card-top">
                  <button
                    type="button"
                    className={`layer-cur-btn ${isCurrent ? 'active' : ''}`}
                    onClick={() => onSetCurrentLayer(layer.name)}
                    title="Set as Current Layer"
                  >
                    {isCurrent ? '✓' : '○'}
                  </button>

                  <input
                    type="color"
                    className="layer-color-input"
                    value={layer.color}
                    onChange={(e) => onUpdateLayer(layer.name, { color: e.target.value })}
                    title="Layer Color"
                  />

                  <span
                    className="layer-name"
                    onClick={() => onSetCurrentLayer(layer.name)}
                    title={layer.description || layer.name}
                  >
                    {layer.name}
                  </span>

                  <span className="layer-count">{count}</span>

                  <div className="layer-toggles">
                    <button
                      type="button"
                      className={`ltog ${layer.visible ? 'on' : 'off'}`}
                      onClick={() => onUpdateLayer(layer.name, { visible: !layer.visible })}
                      title={layer.visible ? 'Hide Layer (On)' : 'Show Layer (Off)'}
                    >
                      ☀
                    </button>
                    <button
                      type="button"
                      className={`ltog ${layer.frozen ? 'frozen' : ''}`}
                      onClick={() => onUpdateLayer(layer.name, { frozen: !layer.frozen })}
                      title={layer.frozen ? 'Thaw Layer' : 'Freeze Layer'}
                    >
                      ❄
                    </button>
                    <button
                      type="button"
                      className={`ltog ${layer.locked ? 'locked' : ''}`}
                      onClick={() => onUpdateLayer(layer.name, { locked: !layer.locked })}
                      title={layer.locked ? 'Unlock Layer' : 'Lock Layer'}
                    >
                      {layer.locked ? '🔒' : '🔓'}
                    </button>
                    <button
                      type="button"
                      className="ltog"
                      onClick={() => onIsolateLayer(layer.name)}
                      title="Isolate Only This Layer"
                    >
                      ◎
                    </button>
                    {layer.name !== '0' && (
                      <button
                        type="button"
                        className="ltog danger"
                        onClick={() => onDeleteLayer(layer.name)}
                        title="Delete Layer (moves entities to layer 0)"
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>

                <div className="layer-card-meta">
                  <select
                    value={layer.linetype}
                    onChange={(e) =>
                      onUpdateLayer(layer.name, { linetype: e.target.value as Exclude<LinetypeName, 'BYLAYER'> })
                    }
                    title="Layer Linetype"
                  >
                    {ALL_LINETYPES.map((lt) => (
                      <option key={lt} value={lt}>{lt}</option>
                    ))}
                  </select>
                  <select
                    value={layer.lineweight}
                    onChange={(e) => onUpdateLayer(layer.name, { lineweight: parseFloat(e.target.value) })}
                    title="Layer Lineweight"
                  >
                    {STANDARD_LINEWEIGHTS.map((w) => (
                      <option key={w} value={w}>{w.toFixed(2)} mm</option>
                    ))}
                  </select>
                  <label className="print-check" title="Plot / Print this layer to PDF">
                    <input
                      type="checkbox"
                      checked={layer.printable}
                      onChange={(e) => onUpdateLayer(layer.name, { printable: e.target.checked })}
                    />
                    Plot
                  </label>
                  {doc.plotStyleMode === 'stb' && (doc.stbTable?.length ?? 0) > 0 && (
                    <select
                      value={layer.plotStyleName ?? ''}
                      onChange={(e) => onUpdateLayer(layer.name, { plotStyleName: e.target.value || undefined })}
                      title="Named Plot Style (.STB)"
                      aria-label={`Plot style for layer ${layer.name}`}
                    >
                      <option value="">Normal (.STB)</option>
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
      </div>
    </aside>
  );
});
