import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DEG2RAD, HatchPatternName, RAD2DEG } from '@geom/index';
import {
  ALL_LINETYPES,
  applyInsertAttributeValues,
  syncBlockAttrParamLinks,
  syncBlockAttributes,
  syncInsertAttributes,
  AppLanguage,
  BlockAttributeDef,
  CAD_SWATCH_PALETTE,
  CadDocument,
  CadEntity,
  cloneEntity,
  CUSTOM_PROPERTY_MAX_COUNT,
  CUSTOM_PROPERTY_MAX_KEY_LEN,
  CUSTOM_PROPERTY_MAX_VALUE_LEN,
  downloadBlob,
  GDT_SYMBOL_CHAR,
  GdtSymbol,
  getEntityMetrics,
  isEntityLocked,
  LinetypeName,
  sanitizeCustomProperties,
  STANDARD_LINEWEIGHTS,
  normalizeHyperlinkUrl,
  stretchParamAxis,
} from '@core/index';
import { evaluateTableFormulas, exportTableToCsv } from '@scripting/index';
import { isCamPartCandidate, isContourInsideAnother } from '@cam/index';
import { isOpeningBlockInsert } from '@niche/index';
import { AttributeValuesEditor } from './BlockXrefPanels';

/** Commit numeric property edits on blur / Enter / spinner step so typing "125" creates 1 undo entry, not 3! */
const DraftNumberInput: React.FC<{
  value: number;
  step: number;
  label?: string;
  disabled?: boolean;
  onCommit: (v: number) => void;
}> = ({ value, step, label, disabled, onCommit }) => {
  const formatted = String(Number(value.toFixed(4)));
  const [draft, setDraft] = useState(formatted);
  const [focused, setFocused] = useState(false);
  const cancelOnBlurRef = useRef(false);

  useEffect(() => {
    if (!focused) setDraft(formatted);
  }, [formatted, focused]);

  const commit = (raw: string) => {
    const v = parseFloat(raw);
    if (Number.isFinite(v) && Math.abs(v - value) > 1e-9) {
      onCommit(v);
    } else {
      setDraft(formatted);
    }
  };

  return (
    <input
      type="number"
      aria-label={label}
      step={step}
      disabled={disabled}
      value={draft}
      onFocus={() => {
        cancelOnBlurRef.current = false;
        setFocused(true);
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setFocused(false);
        if (cancelOnBlurRef.current) {
          cancelOnBlurRef.current = false;
          setDraft(formatted);
          return;
        }
        commit(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          // Trigger onBlur once so pressing Enter NEVER double-commits two undo entries!
          cancelOnBlurRef.current = false;
          (e.currentTarget as HTMLInputElement).blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          cancelOnBlurRef.current = true;
          setDraft(formatted);
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
    />
  );
};

interface PropertiesPanelProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  blockEditorFields?: ReadonlyMap<string, BlockAttributeDef>;
  uiLang?: AppLanguage;
  onUpdateEntities: (updater: (e: CadEntity) => CadEntity) => void;
  /** Whole-document change as one undo step (used by ATTSYNC so layout/paper-space copies are synced too). */
  onUpdateDoc?: (patch: (d: CadDocument) => CadDocument) => void;
  /** Open Block Attributes › add field for the selected copy (block without any field yet). */
  onAddBlockField?: () => void;
  onUpdateCustomProperties?: (next: Record<string, string>) => void;
  onSelectIds: (ids: Set<string>) => void;
  onClose: () => void;
  /** Screen edge the panel is docked on (default left). */
  dockSide?: 'left' | 'right';
  /** Auto-hide panel slid out over the canvas from its edge tab. */
  dockFlyout?: boolean;
  /** Pin / move-side buttons rendered in the header before the close button. */
  dockControls?: React.ReactNode;
  /** Show the woodworking "Cut list part" fields (CNC / CAM preview group enabled). */
  showCutListMeta?: boolean;
}

const HATCH_PATTERNS: HatchPatternName[] = [
  'SOLID',
  'ANSI31',
  'ANSI32',
  'ANSI37',
  'CROSS',
  'NET',
  'DASH',
  'DOTS',
  'AR-BRICK',
  'AR-CONC',
  'HEX',
  'ZIGZAG',
  'GRASS',
];

export const PropertiesPanel: React.FC<PropertiesPanelProps> = React.memo(({
  doc,
  selectedIds,
  blockEditorFields,
  uiLang = 'en',
  onUpdateEntities,
  onUpdateDoc,
  onAddBlockField,
  onUpdateCustomProperties,
  onSelectIds,
  onClose,
  dockSide = 'left',
  dockFlyout = false,
  dockControls,
  showCutListMeta = false,
}) => {
  const da = uiLang === 'da';
  const [newPropKey, setNewPropKey] = useState('');
  const [newPropVal, setNewPropVal] = useState('');
  const [propNotice, setPropNotice] = useState<string | null>(null);
  const customPropEntries = useMemo(
    () => Object.entries(doc.customProperties ?? {}),
    [doc.customProperties],
  );
  const tryAddCustomProp = () => {
    if (!onUpdateCustomProperties) return;
    const key = newPropKey.trim();
    if (!key) return;
    if (key === '__proto__' || key === 'constructor' || key === 'prototype' || key in Object.prototype) {
      setPropNotice(da ? `Feltnavnet "${key}" er reserveret og kan ikke bruges.` : `Field name "${key}" is reserved and cannot be used.`);
      return;
    }
    const existing = doc.customProperties ?? {};
    if (!Object.prototype.hasOwnProperty.call(existing, key) && Object.keys(existing).length >= CUSTOM_PROPERTY_MAX_COUNT) {
      setPropNotice(
        da
          ? `Maksimum ${CUSTOM_PROPERTY_MAX_COUNT} brugerdefinerede egenskaber nået.`
          : `Maximum of ${CUSTOM_PROPERTY_MAX_COUNT} custom properties reached.`,
      );
      return;
    }
    const next = sanitizeCustomProperties({ ...existing, [key]: newPropVal });
    onUpdateCustomProperties(next);
    setNewPropKey('');
    setNewPropVal('');
    setPropNotice(null);
  };
  const selected = useMemo(
    () => (selectedIds.size === 0 ? [] : doc.entities.filter((e) => selectedIds.has(e.id))),
    [doc.entities, selectedIds],
  );
  const single = selected.length === 1 ? selected[0] : null;
  const field = single?.type === 'text' ? blockEditorFields?.get(single.id) : undefined;
  const hasSelectedField = selected.some((entity) => blockEditorFields?.has(entity.id));
  const prec = doc.settings.precision;
  const singleLocked = single ? isEntityLocked(single, doc) : false;
  const allLocked = selected.length > 0 && selected.every((e) => isEntityLocked(e, doc));
  const anyLocked = selected.some((e) => isEntityLocked(e, doc));

  const commonVal = <T,>(getter: (e: CadEntity) => T): T | '*VARIES*' => {
    if (selected.length === 0) return '*VARIES*';
    const first = getter(selected[0]);
    for (let i = 1; i < selected.length; i++) {
      if (getter(selected[i]) !== first) return '*VARIES*';
    }
    return first;
  };

  const updateUnlockedSelected = (updater: (e: CadEntity) => CadEntity) => {
    if (allLocked) return;
    const anyChanged = selected.some((ent) => {
      if (isEntityLocked(ent, doc)) return false;
      const next = updater(ent);
      return next !== ent && JSON.stringify(next) !== JSON.stringify(ent);
    });
    if (!anyChanged) return;
    onUpdateEntities((ent) => (selectedIds.has(ent.id) && !isEntityLocked(ent, doc) ? updater(ent) : ent));
  };

  /** Grip value typed here → linked field (e.g. WIDTH) follows, exactly like dragging the grip on the canvas. */
  const syncLinkedFields = (c: CadEntity) => {
    if (c.type !== 'insert') return;
    const blk = doc.blocks[c.blockName];
    if (!blk?.attrParamLinks?.length) return;
    c.attributes = syncBlockAttrParamLinks(c, blk, 'paramToAttr').attributes;
  };

  const updateSingle = (fn: (copy: CadEntity) => void) => {
    if (!single || singleLocked) return;
    // Probe mutation first so rejected/no-op values (e.g. Radius <= 0) NEVER push phantom undo entries or dirty the doc!
    const probe = cloneEntity(single);
    fn(probe);
    if (JSON.stringify(probe) === JSON.stringify(single)) return;
    onUpdateEntities((e) => {
      if (e.id !== single.id || isEntityLocked(e, doc)) return e;
      const c = cloneEntity(e);
      fn(c);
      return c;
    });
  };

  /** Merge cut-list fields and drop empty ones, so clearing every field removes the metadata entirely. */
  const setCutMeta = (c: CadEntity, patch: NonNullable<CadEntity['cutListMeta']>) => {
    const merged: Record<string, unknown> = { ...(c.cutListMeta ?? {}), ...patch };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    c.cutListMeta = Object.keys(merged).length > 0 ? (merged as CadEntity['cutListMeta']) : undefined;
  };
  // Cut list fields only make sense on a part outline (never on a hole / pocket inside a part)
  // Holes, sheet frames (DEFPOINTS), kerf toolpaths and non-printing outlines are not cut-list parts
  const singleIsHole = useMemo(
    () => (single && showCutListMeta ? !isCamPartCandidate(doc, single) || isContourInsideAnother(doc, single) : false),
    [doc, single, showCutListMeta],
  );

  const numField = (label: string, val: number, onChange: (n: number) => void, step = 1, title?: string) => (
    <div className="prop-row" key={label} title={title}>
      <label>{label}</label>
      <DraftNumberInput value={val} step={step} label={label} disabled={singleLocked} onCommit={onChange} />
    </div>
  );

  const textGeometryFields = (text: Extract<CadEntity, { type: 'text' | 'mtext' }>, minimumHeight = 0.2) => (
    <>
      {numField('Pos X', text.position.x, (v) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.position.x = v; }))}
      {numField('Pos Y', text.position.y, (v) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.position.y = v; }))}
      {numField('Height', text.height, (v) => updateSingle((c) => { if ((c.type === 'text' || c.type === 'mtext') && v > minimumHeight) c.height = v; }))}
      {numField('Rotation °', text.rotation * RAD2DEG, (v) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.rotation = v * DEG2RAD; }))}
    </>
  );

  // Group counts by type when multiple selected
  const typeCounts = new Map<string, number>();
  for (const e of selected) typeCounts.set(e.type, (typeCounts.get(e.type) ?? 0) + 1);

  const metrics = single ? getEntityMetrics(single, doc) : null;

  return (
    <aside
      className={`cad-dock-panel ${dockSide}-dock props-dock${dockFlyout ? ' dock-flyout' : ''}`}
      data-side-panel="props"
      aria-label={da ? 'Egenskaber' : 'Properties'}
      tabIndex={-1}
    >
      <div className="dock-header">
        <span className="dock-title">Properties Inspector</span>
        <div className="dock-header-actions">
          {dockControls}
          <button
            type="button"
            className="dock-close"
            onClick={onClose}
            title={da ? 'Luk Egenskaber (Ctrl+1) — åbn igen fra fanen i kanten' : 'Close Properties (Ctrl+1)'}
            aria-label={da ? 'Luk Egenskaber' : 'Close Properties'}
          >
            ✕
          </button>
        </div>
      </div>

      <div className="dock-body">
        {selected.length === 0 ? (
          <div className="prop-empty">
            <div className="prop-section-title">Drawing Overview</div>
            <div className="prop-kv"><span>Drawing</span><strong>{doc.name}</strong></div>
            <div className="prop-kv"><span>Entities</span><strong>{doc.entities.length}</strong></div>
            <div className="prop-kv"><span>Layers</span><strong>{doc.layers.length}</strong></div>
            <div className="prop-kv"><span>Blocks</span><strong>{Object.keys(doc.blocks).length}</strong></div>
            <div className="prop-kv"><span>Constraints</span><strong>{doc.constraints?.length ?? 0}</strong></div>
            <div className="prop-kv"><span>Parameters</span><strong>{doc.parameters?.length ?? 0}</strong></div>
            <div className="prop-kv"><span>Units</span><strong>{doc.settings.units}</strong></div>
            <div className="prop-kv"><span>Grid Spacing</span><strong>{doc.settings.gridSpacing}</strong></div>

            <div className="prop-section" style={{ marginTop: 10 }} data-testid="doc-custom-properties">
              <div className="prop-section-title">
                {da ? 'Brugerdefinerede egenskaber' : 'Custom Properties'}
              </div>
              {customPropEntries.length === 0 ? (
                <p className="prop-hint" style={{ margin: '4px 0 8px' }}>
                  {da
                    ? 'Ingen brugerdefinerede egenskaber endnu. Brug Opdel emner eller tilføj frie metadatafelter (fx Material, Quantity, PartInfo).'
                    : 'No custom properties yet. Split Parts or add free metadata fields (e.g. Material, Quantity, PartInfo).'}
                </p>
              ) : (
                <div className="prop-custom-list">
                  {customPropEntries.map(([k, v]) => {
                    const lineCount = Math.min(4, Math.max(1, v.split('\n').length));
                    return (
                      <div className="prop-custom-row" key={k}>
                        <span className="prop-custom-key" title={k}>{k}</span>
                        {onUpdateCustomProperties ? (
                          <>
                            <textarea
                              className="prop-custom-val"
                              aria-label={`${da ? 'Egenskab' : 'Property'} ${k}`}
                              rows={lineCount}
                              maxLength={CUSTOM_PROPERTY_MAX_VALUE_LEN}
                              defaultValue={v}
                              key={`${k}:${v}`}
                              onBlur={(e) => {
                                const nextVal = e.target.value.replace(/\r\n?/g, '\n');
                                if (nextVal === v.replace(/\r\n?/g, '\n')) return;
                                onUpdateCustomProperties(
                                  sanitizeCustomProperties({ ...(doc.customProperties ?? {}), [k]: nextVal }),
                                );
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                  e.preventDefault();
                                  (e.currentTarget as HTMLTextAreaElement).blur();
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  (e.currentTarget as HTMLTextAreaElement).value = v;
                                  (e.currentTarget as HTMLTextAreaElement).blur();
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="prop-custom-del"
                              title={da ? `Fjern egenskab "${k}"` : `Remove property "${k}"`}
                              aria-label={da ? `Fjern ${k}` : `Remove ${k}`}
                              onClick={() => {
                                const copy = { ...(doc.customProperties ?? {}) };
                                delete copy[k];
                                onUpdateCustomProperties(sanitizeCustomProperties(copy));
                              }}
                            >
                              ✕
                            </button>
                          </>
                        ) : (
                          <strong className="prop-custom-val-ro" title={v}>{v}</strong>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {onUpdateCustomProperties && (
                <div className="prop-custom-add">
                  <input
                    type="text"
                    maxLength={CUSTOM_PROPERTY_MAX_KEY_LEN}
                    placeholder={da ? 'Feltnavn' : 'Field name'}
                    value={newPropKey}
                    onChange={(e) => setNewPropKey(e.target.value)}
                    aria-label={da ? 'Nyt egenskabsnavn' : 'New custom property name'}
                  />
                  <input
                    type="text"
                    maxLength={CUSTOM_PROPERTY_MAX_VALUE_LEN}
                    placeholder={da ? 'Værdi' : 'Value'}
                    value={newPropVal}
                    onChange={(e) => setNewPropVal(e.target.value)}
                    aria-label={da ? 'Ny egenskabsværdi' : 'New custom property value'}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newPropKey.trim()) {
                        tryAddCustomProp();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="mini-btn"
                    disabled={!newPropKey.trim()}
                    onClick={tryAddCustomProp}
                  >
                    + {da ? 'Tilføj' : 'Add'}
                  </button>
                </div>
              )}
              {propNotice && (
                <p className="prop-hint" role="alert" style={{ color: 'var(--amber)', marginTop: 4 }}>
                  {propNotice}
                </p>
              )}
            </div>

            <p className="prop-hint">
              Click any object or drag a selection box (Left→Right = Blue Window, Right→Left = Green Crossing) to inspect & edit exact geometry.
            </p>
          </div>
        ) : field && single?.type === 'text' ? (
          <div className="prop-section" data-testid="bedit-field-properties">
            <div className="prop-section-title">{da ? 'Blokfelt' : 'Block Field'}</div>
            <div className="prop-kv"><span>{da ? 'Feltnavn' : 'Field name'}</span><strong>{field.tag}</strong></div>
            {textGeometryFields(single, 0)}
            <p className="prop-hint">
              {da
                ? 'Flyt feltet med grebet på lærredet. Brug Redigér værdier på en indsat blok til at ændre dens værdi.'
                : 'Move the field with its canvas grip. Use Edit Values on an inserted block to change its value.'}
            </p>
          </div>
        ) : hasSelectedField ? (
          <p className="prop-hint">
            {da ? 'Vælg ét felt for at redigere dets placering, højde og rotation.' : 'Select one field to edit its position, height and rotation.'}
          </p>
        ) : (
          <>
            <div className="prop-selection-header">
              <strong>
                {single ? single.type.toUpperCase() : `Selection (${selected.length})`}
              </strong>
              {selected.length > 1 && (
                <select
                  className="prop-filter"
                  value="ALL"
                  onChange={(e) => {
                    if (e.target.value === 'ALL') return;
                    onSelectIds(new Set(selected.filter((x) => x.type === e.target.value).map((x) => x.id)));
                  }}
                >
                  <option value="ALL">All ({selected.length})</option>
                  {Array.from(typeCounts.entries()).map(([t, c]) => (
                    <option key={t} value={t}>
                      Filter: {t.toUpperCase()} ({c})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* GENERAL PROPERTIES */}
            {anyLocked && (
              <div className="prop-hint" style={{ color: 'var(--amber)', marginBottom: 6 }}>
                🔒 {allLocked ? 'Selected object is on a locked layer (read-only).' : 'Some selected objects are on locked layers and will be skipped.'}
              </div>
            )}
            <div className="prop-section">
              <div className="prop-section-title">General</div>

              <div className="prop-row">
                <label>Layer</label>
                <select
                  disabled={allLocked}
                  value={String(commonVal((e) => e.layer))}
                  onChange={(e) => {
                    const layer = e.target.value;
                    if (layer === '*VARIES*') return;
                    updateUnlockedSelected((ent) => ({ ...ent, layer }));
                  }}
                >
                  {commonVal((e) => e.layer) === '*VARIES*' && <option value="*VARIES*">*Varies*</option>}
                  {doc.layers.map((l) => (
                    <option key={l.name} value={l.name}>{l.name}</option>
                  ))}
                </select>
              </div>

              <div className="prop-row">
                <label>Color</label>
                <select
                  disabled={allLocked}
                  value={String(commonVal((e) => e.color))}
                  onChange={(e) => {
                    const color = e.target.value;
                    if (color === '*VARIES*') return;
                    updateUnlockedSelected((ent) => ({ ...ent, color, colorAci: undefined, colorTrueColor: undefined }));
                  }}
                >
                  {commonVal((e) => e.color) === '*VARIES*' && <option value="*VARIES*">*Varies*</option>}
                  <option value="BYLAYER">ByLayer</option>
                  <option value="BYBLOCK">ByBlock</option>
                  {CAD_SWATCH_PALETTE.map((sw) => (
                    <option key={sw.hex} value={sw.hex}>{sw.name}</option>
                  ))}
                </select>
              </div>

              <div className="prop-row">
                <label>Linetype</label>
                <select
                  disabled={allLocked}
                  value={String(commonVal((e) => e.linetype))}
                  onChange={(e) => {
                    const lt = e.target.value as LinetypeName;
                    if ((lt as string) === '*VARIES*') return;
                    updateUnlockedSelected((ent) => ({ ...ent, linetype: lt }));
                  }}
                >
                  {commonVal((e) => e.linetype) === '*VARIES*' && <option value="*VARIES*">*Varies*</option>}
                  <option value="BYLAYER">ByLayer</option>
                  {ALL_LINETYPES.map((lt) => (
                    <option key={lt} value={lt}>{lt}</option>
                  ))}
                </select>
              </div>

              {doc.plotStyleMode === 'stb' && (doc.stbTable?.length ?? 0) > 0 && (
                <div className="prop-row">
                  <label>Plot Style</label>
                  <select
                    disabled={allLocked}
                    value={String(commonVal((e) => e.plotStyleName ?? 'BYLAYER'))}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '*VARIES*') return;
                      updateUnlockedSelected((ent) => ({ ...ent, plotStyleName: val === 'BYLAYER' ? undefined : val }));
                    }}
                  >
                    {commonVal((e) => e.plotStyleName ?? 'BYLAYER') === '*VARIES*' && <option value="*VARIES*">*Varies*</option>}
                    <option value="BYLAYER">ByLayer</option>
                    {(doc.stbTable ?? []).map((st) => (
                      <option key={st.name} value={st.name}>{st.name}</option>
                    ))}
                  </select>
                </div>
              )}

              <div className="prop-row">
                <label>Lineweight</label>
                <select
                  disabled={allLocked}
                  value={String(commonVal((e) => e.lineweight))}
                  onChange={(e) => {
                    const lw = parseFloat(e.target.value);
                    if (Number.isNaN(lw)) return;
                    updateUnlockedSelected((ent) => ({ ...ent, lineweight: lw }));
                  }}
                >
                  {commonVal((e) => e.lineweight) === '*VARIES*' && <option value="*VARIES*">*Varies*</option>}
                  <option value="-1">ByLayer</option>
                  {STANDARD_LINEWEIGHTS.map((w) => (
                    <option key={w} value={w}>{w.toFixed(2)} mm</option>
                  ))}
                </select>
              </div>

              {single && numField('LT Scale', single.ltscale, (v) => updateSingle((c) => { c.ltscale = Math.max(0.05, v); }), 0.1)}
              {single && numField('Transp %', Math.round((single.transparency ?? 0) * 100), (v) => updateSingle((c) => { c.transparency = Math.max(0, Math.min(0.9, v / 100)); }), 5)}
              {single && (
                <div className="prop-row">
                  <label>Annotative</label>
                  <input
                    type="checkbox"
                    disabled={singleLocked}
                    checked={!!single.annotative}
                    onChange={(e) => updateSingle((c) => { c.annotative = e.target.checked; })}
                  />
                </div>
              )}
              {single && single.type === 'insert' && (doc.blocks[single.blockName]?.dynamicParams?.length ?? 0) > 0 && (
                <fieldset disabled={singleLocked} className="prop-section" style={{ marginTop: 6, border: 'none', padding: 0 }}>
                  <div className="prop-section-title">Dynamic Block</div>
                  {doc.blocks[single.blockName].dynamicParams!.map((param) => {
                    if (param.kind === 'flip') {
                      const isY = param.axis === 'y';
                      return (
                        <div className="prop-row" key={param.id}>
                          <label>{param.name}</label>
                          <input
                            type="checkbox"
                            checked={isY ? !!single.dynamicValues?.flipY : !!single.dynamicValues?.flipX}
                            onChange={(e) =>
                              updateSingle((c) => {
                                if (c.type === 'insert') {
                                  c.dynamicValues = {
                                    ...(c.dynamicValues ?? {}),
                                    ...(isY ? { flipY: e.target.checked } : { flipX: e.target.checked }),
                                  };
                                }
                              })
                            }
                          />
                        </div>
                      );
                    }
                    if (param.kind === 'stretch') {
                      // Opening symbols expose the drawing size. Other dynamic blocks expose the original offset.
                      const openingSize = isOpeningBlockInsert(doc, single);
                      const bp = doc.blocks[single.blockName].basePoint;
                      const isY = stretchParamAxis(param, bp) === 'y';
                      const baseLen = isY ? param.position.y - bp.y : param.position.x - bp.x;
                      const scale = Math.abs(isY ? single.scaleY : single.scaleX) || 1;
                      const stretch = isY ? (single.dynamicValues?.stretchY ?? 0) : (single.dynamicValues?.stretchX ?? 0);
                      const shown = Number(((baseLen + stretch) * scale).toFixed(6));
                      return (
                        <React.Fragment key={param.id}>
                          {numField(
                            `${param.name}${openingSize ? '' : ' offset'} (${doc.settings.units})`,
                            openingSize ? shown : stretch,
                            (v) =>
                              updateSingle((c) => {
                                if (c.type === 'insert' && Number.isFinite(v) && (!openingSize || v > 0)) {
                                  const next = openingSize ? Number((v / scale - baseLen).toFixed(9)) : v;
                                  c.dynamicValues = {
                                    ...(c.dynamicValues ?? {}),
                                    ...(isY ? { stretchY: next } : { stretchX: next }),
                                  };
                                  syncLinkedFields(c);
                                }
                              }),
                            openingSize ? Math.max(1e-6, 5 * scale) : 5,
                            openingSize ? undefined : 'Stretch relative to the original block size, before insert scaling. 0 keeps the original size.',
                          )}
                        </React.Fragment>
                      );
                    }
                    if (param.kind === 'rotate') {
                      return (
                        <React.Fragment key={param.id}>
                          {numField(
                            `${param.name} °`,
                            (single.dynamicValues?.extraRotation ?? 0) * RAD2DEG,
                            (v) =>
                              updateSingle((c) => {
                                if (c.type === 'insert') {
                                  c.dynamicValues = { ...(c.dynamicValues ?? {}), extraRotation: v * DEG2RAD };
                                  syncLinkedFields(c);
                                }
                              }),
                            15,
                          )}
                        </React.Fragment>
                      );
                    }
                    if (param.kind === 'visibility' && param.states) {
                      const keys = Object.keys(param.states);
                      return (
                        <div className="prop-row" key={param.id}>
                          <label>{param.name}</label>
                          <select
                            value={single.dynamicValues?.visibilityState ?? keys[0] ?? ''}
                            onChange={(e) =>
                              updateSingle((c) => {
                                if (c.type === 'insert') {
                                  c.dynamicValues = { ...(c.dynamicValues ?? {}), visibilityState: e.target.value };
                                  syncLinkedFields(c);
                                }
                              })
                            }
                          >
                            {keys.map((k) => (
                              <option key={k} value={k}>{k}</option>
                            ))}
                          </select>
                        </div>
                      );
                    }
                    return null;
                  })}
                </fieldset>
              )}
              {single && single.type === 'insert' && (doc.blocks[single.blockName]?.attDefs?.length ?? 0) === 0 && onAddBlockField && (
                <div className="prop-section" style={{ marginTop: 6 }}>
                  <div className="prop-section-title">Block Attributes</div>
                  <p className="prop-hint" style={{ margin: '2px 0 4px' }}>
                    "{single.blockName}" has no fields (e.g. a seat number) yet.
                  </p>
                  <button type="button" className="mini-btn" data-testid="props-add-field-btn" disabled={singleLocked} onClick={onAddBlockField}>
                    + Add Field…
                  </button>
                </div>
              )}
              {single && single.type === 'insert' && (doc.blocks[single.blockName]?.attDefs?.length ?? 0) > 0 && (
                <fieldset disabled={singleLocked} className="prop-section" style={{ marginTop: 6, border: 'none', padding: 0 }}>
                  <div className="prop-section-title">Block Attributes</div>
                  <AttributeValuesEditor
                    doc={doc}
                    insert={single}
                    disabled={singleLocked}
                    onCommit={(attrs) => {
                      const blk = doc.blocks[single.blockName];
                      onUpdateEntities((e) =>
                        e.id === single.id && e.type === 'insert' && !isEntityLocked(e, doc) ? applyInsertAttributeValues(e, blk, attrs) : e,
                      );
                    }}
                    onSyncBlock={(name) => {
                      const blk = doc.blocks[name];
                      if (!blk) return;
                      // Same scope as ATTSYNC / the out-of-date count: model space AND layouts.
                      if (onUpdateDoc) onUpdateDoc((d) => syncBlockAttributes(d, name));
                      else onUpdateEntities((e) => (e.type === 'insert' && e.blockName === name ? syncInsertAttributes(e, blk) : e));
                    }}
                  />
                  {onAddBlockField && (
                    <button type="button" className="mini-btn" data-testid="props-add-another-field-btn" style={{ marginTop: 4 }} onClick={onAddBlockField}>
                      + Add Field…
                    </button>
                  )}
                </fieldset>
              )}
              {single && showCutListMeta && !singleIsHole && ((single.type === 'polyline' && single.closed) ||
                single.type === 'circle' ||
                (single.type === 'ellipse' && (single.startAngle === undefined || single.endAngle === undefined || Math.abs(Math.abs(single.endAngle - single.startAngle) - Math.PI * 2) < 1e-3 || Math.abs(single.endAngle - single.startAngle) < 1e-6)) ||
                (single.type === 'spline' && single.closed) ||
                single.cutListMeta) && (
                <fieldset disabled={singleLocked} className="prop-section" data-testid="cutlist-meta" style={{ marginTop: 6, border: 'none', padding: 0 }}>
                  <div className="prop-section-title" title="Used by CUTLIST (Output › Cut List). Empty fields use the material and thickness you pick when running CUTLIST.">
                    Cut list part
                  </div>
                  <div className="prop-row">
                    <label>Part name</label>
                    <input
                      type="text"
                      placeholder="Panel 1, 2, …"
                      value={single.cutListMeta?.partName ?? ''}
                      onChange={(e) =>
                        updateSingle((c) => {
                          const v = e.target.value;
                          setCutMeta(c, { partName: v.trim() ? v : undefined });
                        })
                      }
                    />
                  </div>
                  <div className="prop-row">
                    <label>Quantity</label>
                    <DraftNumberInput
                      value={single.cutListMeta?.quantity ?? 1}
                      step={1}
                      disabled={singleLocked}
                      onCommit={(v) =>
                        updateSingle((c) => {
                          const q = Math.max(1, Math.floor(v));
                          setCutMeta(c, { quantity: q === 1 ? undefined : q });
                        })
                      }
                    />
                  </div>
                  <div className="prop-row">
                    <label title="Direction of the wood grain: 0° = along X, 90° = along Y. Length is measured along the grain.">Grain (°)</label>
                    <DraftNumberInput
                      value={single.cutListMeta?.grainAngleDeg ?? 0}
                      step={90}
                      disabled={singleLocked}
                      onCommit={(v) =>
                        updateSingle((c) => {
                          const g = ((v % 360) + 360) % 360;
                          setCutMeta(c, { grainAngleDeg: g === 0 ? undefined : g });
                        })
                      }
                    />
                  </div>
                  <div className="prop-row">
                    <label>Material</label>
                    <input
                      type="text"
                      placeholder="(as chosen in CUTLIST)"
                      value={single.cutListMeta?.material ?? ''}
                      onChange={(e) =>
                        updateSingle((c) => {
                          const v = e.target.value;
                          setCutMeta(c, { material: v.trim() ? v : undefined });
                        })
                      }
                    />
                  </div>
                  <div className="prop-row">
                    <label>Thickness ({doc.settings.units})</label>
                    <DraftNumberInput
                      value={single.cutListMeta?.thickness ?? 0}
                      step={doc.settings.units === 'in' ? 0.125 : 1}
                      disabled={singleLocked}
                      onCommit={(v) =>
                        updateSingle((c) => {
                          setCutMeta(c, { thickness: v > 0 ? v : undefined });
                        })
                      }
                    />
                  </div>
                </fieldset>
              )}
              {single && (
                <div className="prop-row">
                  <label>Hyperlink</label>
                  <div style={{ display: 'flex', gap: 4, flex: 1 }}>
                    <input
                      type="text"
                      disabled={singleLocked}
                      style={{ flex: 1, minWidth: 0 }}
                      placeholder="https://..."
                      value={single.url ?? ''}
                      onChange={(e) => updateSingle((c) => { c.url = e.target.value.trim() || undefined; })}
                    />
                    {single.url && (() => {
                      const link = normalizeHyperlinkUrl(single.url);
                      return (
                        <button
                          type="button"
                          className="mini-btn"
                          style={{ flex: '0 0 auto' }}
                          disabled={!link.url}
                          onClick={() => {
                            if (link.url) window.open(link.url, '_blank', 'noopener,noreferrer');
                          }}
                          title={link.url ? `Open ${link.url} in a new tab` : link.error ?? 'This link cannot be opened'}
                          aria-label="Open hyperlink"
                        >
                          ↗
                        </button>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>

            {/* GEOMETRY PROPERTIES (SINGLE SELECTION) */}
            {single && (
              <div className="prop-section">
                <div className="prop-section-title">Geometry</div>
                <fieldset disabled={singleLocked} className={single.type === 'table' ? 'prop-table-fields' : undefined} style={{ border: 'none', padding: 0, margin: 0 }}>

                {single.type === 'line' && (
                  <>
                    {numField('Start X', single.p1.x, (v) => updateSingle((c) => { if (c.type === 'line') c.p1.x = v; }))}
                    {numField('Start Y', single.p1.y, (v) => updateSingle((c) => { if (c.type === 'line') c.p1.y = v; }))}
                    {numField('End X', single.p2.x, (v) => updateSingle((c) => { if (c.type === 'line') c.p2.x = v; }))}
                    {numField('End Y', single.p2.y, (v) => updateSingle((c) => { if (c.type === 'line') c.p2.y = v; }))}
                  </>
                )}

                {single.type === 'circle' && (
                  <>
                    {numField('Center X', single.center.x, (v) => updateSingle((c) => { if (c.type === 'circle') c.center.x = v; }))}
                    {numField('Center Y', single.center.y, (v) => updateSingle((c) => { if (c.type === 'circle') c.center.y = v; }))}
                    {numField('Radius', single.radius, (v) => updateSingle((c) => { if (c.type === 'circle' && v > 0) c.radius = v; }))}
                    {numField('Diameter', single.radius * 2, (v) => updateSingle((c) => { if (c.type === 'circle' && v > 0) c.radius = v * 0.5; }))}
                  </>
                )}

                {single.type === 'arc' && (
                  <>
                    {numField('Center X', single.center.x, (v) => updateSingle((c) => { if (c.type === 'arc') c.center.x = v; }))}
                    {numField('Center Y', single.center.y, (v) => updateSingle((c) => { if (c.type === 'arc') c.center.y = v; }))}
                    {numField('Radius', single.radius, (v) => updateSingle((c) => { if (c.type === 'arc' && v > 0) c.radius = v; }))}
                    {numField('Start Deg', single.startAngle * RAD2DEG, (v) => updateSingle((c) => { if (c.type === 'arc') c.startAngle = v * DEG2RAD; }))}
                    {numField('End Deg', single.endAngle * RAD2DEG, (v) => updateSingle((c) => { if (c.type === 'arc') c.endAngle = v * DEG2RAD; }))}
                  </>
                )}

                {single.type === 'ellipse' && (
                  <>
                    {numField('Center X', single.center.x, (v) => updateSingle((c) => { if (c.type === 'ellipse') c.center.x = v; }))}
                    {numField('Center Y', single.center.y, (v) => updateSingle((c) => { if (c.type === 'ellipse') c.center.y = v; }))}
                    {numField('Radius X', single.rx, (v) => updateSingle((c) => { if (c.type === 'ellipse' && v > 0) c.rx = v; }))}
                    {numField('Radius Y', single.ry, (v) => updateSingle((c) => { if (c.type === 'ellipse' && v > 0) c.ry = v; }))}
                    {numField('Rotation °', single.rotation * RAD2DEG, (v) => updateSingle((c) => { if (c.type === 'ellipse') c.rotation = v * DEG2RAD; }))}
                  </>
                )}

                {single.type === 'polyline' && (
                  <>
                    <div className="prop-kv"><span>Vertices</span><strong>{single.vertices.length}</strong></div>
                    <div className="prop-row">
                      <label>Closed</label>
                      <input
                        type="checkbox"
                        checked={single.closed}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'polyline') c.closed = e.target.checked; })}
                      />
                    </div>
                    {numField('Global Width', single.width ?? 0, (v) => updateSingle((c) => { if (c.type === 'polyline') c.width = v > 0 ? v : undefined; }), 0.5)}
                  </>
                )}

                {(single.type === 'text' || single.type === 'mtext') && (
                  <>
                    <div className="prop-row col">
                      <label>Content</label>
                      <textarea
                        rows={single.type === 'mtext' ? 3 : 2}
                        value={single.text}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.text = e.target.value; })}
                      />
                    </div>
                    {textGeometryFields(single)}
                    <div className="prop-row">
                      <label>Font</label>
                      <select
                        value={single.fontFamily ?? 'sans'}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.fontFamily = e.target.value as any; })}
                      >
                        <option value="sans">Sans (Inter/Arial)</option>
                        <option value="mono">Monospace (ISO)</option>
                        <option value="serif">Serif (Roman)</option>
                      </select>
                    </div>
                    <div className="prop-row">
                      <label>Bold</label>
                      <input type="checkbox" checked={!!single.bold} onChange={(e) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.bold = e.target.checked; })} />
                    </div>
                  </>
                )}

                {single.type === 'hatch' && (
                  <>
                    <div className="prop-row">
                      <label>Pattern</label>
                      <select
                        value={single.pattern}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'hatch') c.pattern = e.target.value as HatchPatternName; })}
                      >
                        {HATCH_PATTERNS.map((p) => <option key={p} value={p}>{p}</option>)}
                      </select>
                    </div>
                    {numField('Scale', single.scale, (v) => updateSingle((c) => { if (c.type === 'hatch' && v > 0.05) c.scale = v; }), 0.25)}
                    {numField('Angle °', single.angle, (v) => updateSingle((c) => { if (c.type === 'hatch') c.angle = v; }), 15)}
                  </>
                )}

                {single.type === 'dimension' && (
                  <>
                    <div className="prop-kv"><span>Dim Type</span><strong>{single.dimType.toUpperCase()}</strong></div>
                    <div className="prop-row">
                      <label>Override</label>
                      <input
                        type="text"
                        placeholder="Auto value"
                        value={single.textOverride ?? ''}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'dimension') c.textOverride = e.target.value || undefined; })}
                      />
                    </div>
                    {numField('Dim Scale', single.dimScale ?? doc.dimStyle.scale, (v) => updateSingle((c) => { if (c.type === 'dimension' && v > 0.05) c.dimScale = v; }), 0.1)}
                  </>
                )}

                {single.type === 'leader' && (
                  <>
                    <div className="prop-row col">
                      <label>Callout Text</label>
                      <input
                        type="text"
                        value={single.text}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'leader') c.text = e.target.value; })}
                      />
                    </div>
                    {numField('Text Height', single.textHeight, (v) => updateSingle((c) => { if (c.type === 'leader' && v > 0.5) c.textHeight = v; }))}
                  </>
                )}

                {single.type === 'insert' && (
                  <>
                    <div className="prop-kv"><span>Block Name</span><strong>{single.blockName}</strong></div>
                    {numField('Pos X', single.position.x, (v) => updateSingle((c) => { if (c.type === 'insert') c.position.x = v; }))}
                    {numField('Pos Y', single.position.y, (v) => updateSingle((c) => { if (c.type === 'insert') c.position.y = v; }))}
                    {numField('Scale X', single.scaleX, (v) => updateSingle((c) => { if (c.type === 'insert' && v !== 0) c.scaleX = v; }), 0.1)}
                    {numField('Scale Y', single.scaleY, (v) => updateSingle((c) => { if (c.type === 'insert' && v !== 0) c.scaleY = v; }), 0.1)}
                    {numField('Rotation °', single.rotation * RAD2DEG, (v) => updateSingle((c) => { if (c.type === 'insert') c.rotation = v * DEG2RAD; }), 15)}
                  </>
                )}

                {single.type === 'donut' && (
                  <>
                    {numField('Center X', single.center.x, (v) => updateSingle((c) => { if (c.type === 'donut') c.center.x = v; }))}
                    {numField('Center Y', single.center.y, (v) => updateSingle((c) => { if (c.type === 'donut') c.center.y = v; }))}
                    {numField('Inner R', single.innerRadius, (v) => updateSingle((c) => { if (c.type === 'donut' && v >= 0) c.innerRadius = v; }))}
                    {numField('Outer R', single.outerRadius, (v) => updateSingle((c) => { if (c.type === 'donut' && v > 0) c.outerRadius = v; }))}
                  </>
                )}

                {single.type === 'mline' && (
                  <>
                    {numField('Wall Width', single.width, (v) => updateSingle((c) => { if (c.type === 'mline' && v > 0) c.width = v; }))}
                    <div className="prop-row">
                      <label>Justify</label>
                      <select value={single.justification} onChange={(e) => updateSingle((c) => { if (c.type === 'mline') c.justification = e.target.value as any; })}>
                        <option value="top">Top</option>
                        <option value="zero">Zero (Center)</option>
                        <option value="bottom">Bottom</option>
                      </select>
                    </div>
                    <div className="prop-row">
                      <label>Closed</label>
                      <input type="checkbox" checked={single.closed} onChange={(e) => updateSingle((c) => { if (c.type === 'mline') c.closed = e.target.checked; })} />
                    </div>
                    <div className="prop-row">
                      <label>End Caps</label>
                      <input type="checkbox" checked={single.caps} onChange={(e) => updateSingle((c) => { if (c.type === 'mline') c.caps = e.target.checked; })} />
                    </div>
                  </>
                )}

                {single.type === 'wipeout' && (
                  <div className="prop-row">
                    <label>Show Frame</label>
                    <input type="checkbox" checked={single.showFrame} onChange={(e) => updateSingle((c) => { if (c.type === 'wipeout') c.showFrame = e.target.checked; })} />
                  </div>
                )}

                {single.type === 'table' && (
                  <>
                    <div className="prop-row col">
                      <label htmlFor="prop-table-title">Title</label>
                      <input id="prop-table-title" type="text" value={single.title ?? ''} title={single.title} onChange={(e) => updateSingle((c) => { if (c.type === 'table') c.title = e.target.value; })} />
                    </div>
                    {numField('Text Height', single.textHeight, (v) => updateSingle((c) => { if (c.type === 'table' && v > 1) c.textHeight = v; }))}
                    <div className="prop-kv"><span>Grid</span><strong>{single.rows} × {single.cols}</strong></div>
                    {single.rows > 8 && <div className="prop-table-preview-note">Showing the first 8 rows</div>}
                    <div key={single.id} className="prop-table-grid" role="region" aria-label="Table cells" tabIndex={0}>
                      {single.cells.slice(0, 8).map((row, ri) => (
                        <div key={ri} className="prop-table-grid-row">
                          {row.map((val, ci) => {
                            const fKey = `${ri},${ci}`;
                            const display = single.formulas?.[fKey] ?? val;
                            return (
                              <input
                                key={ci}
                                type="text"
                                aria-label={`Row ${ri + 1}, column ${ci + 1}`}
                                disabled={singleLocked}
                                value={display}
                                onChange={(e) => {
                                  if (singleLocked) return;
                                  const nextVal = e.target.value;
                                  onUpdateEntities((ent) => {
                                    if (ent.id !== single.id || ent.type !== 'table' || isEntityLocked(ent, doc)) return ent;
                                    const nextCells = ent.cells.map((r, rIdx) =>
                                      rIdx === ri ? r.map((cell, cIdx) => (cIdx === ci ? nextVal : cell)) : r,
                                    );
                                    const nextFormulas = { ...(ent.formulas ?? {}) };
                                    if (nextVal.trim().startsWith('=')) nextFormulas[fKey] = nextVal.trim();
                                    else delete nextFormulas[fKey];
                                    return evaluateTableFormulas({ ...ent, cells: nextCells, formulas: nextFormulas });
                                  });
                                }}
                              />
                            );
                          })}
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="mini-btn"
                      style={{ width: '100%' }}
                      onClick={() => {
                        const csv = exportTableToCsv(single);
                        const blob = new Blob([csv], { type: 'text/csv' });
                        downloadBlob(blob, `${single.title || 'table'}.csv`);
                      }}
                    >
                      Export Table CSV
                    </button>
                  </>
                )}

                {single.type === 'spline' && (
                  <>
                    <div className="prop-kv"><span>Points</span><strong>{single.points.length}</strong></div>
                    <div className="prop-row">
                      <label>Method</label>
                      <select
                        value={single.mode ?? 'fit'}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'spline') c.mode = e.target.value as 'fit' | 'cv'; })}
                      >
                        <option value="fit">Fit Points</option>
                        <option value="cv">NURBS CV</option>
                      </select>
                    </div>
                    <div className="prop-row">
                      <label>Closed</label>
                      <input type="checkbox" checked={single.closed} onChange={(e) => updateSingle((c) => { if (c.type === 'spline') c.closed = e.target.checked; })} />
                    </div>
                  </>
                )}

                {single.type === 'gradient' && (
                  <>
                    <div className="prop-row">
                      <label>Style</label>
                      <select
                        value={single.gradientStyle}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'gradient') c.gradientStyle = e.target.value as any; })}
                      >
                        <option value="linear">Linear</option>
                        <option value="radial">Radial</option>
                        <option value="cylindrical">Cylindrical</option>
                        <option value="spherical">Spherical</option>
                      </select>
                    </div>
                    <div className="prop-row">
                      <label>Color 1</label>
                      <input type="color" value={single.color1} onChange={(e) => updateSingle((c) => { if (c.type === 'gradient') c.color1 = e.target.value; })} />
                    </div>
                    <div className="prop-row">
                      <label>Color 2</label>
                      <input type="color" value={single.color2} onChange={(e) => updateSingle((c) => { if (c.type === 'gradient') c.color2 = e.target.value; })} />
                    </div>
                    {numField('Angle °', single.angle, (v) => updateSingle((c) => { if (c.type === 'gradient') c.angle = v; }), 15)}
                    {numField('Opacity', single.opacity ?? 0.65, (v) => updateSingle((c) => { if (c.type === 'gradient') c.opacity = Math.max(0.05, Math.min(1, v)); }), 0.1)}
                  </>
                )}

                {single.type === 'region' && (
                  <>
                    <div className="prop-kv"><span>Loops</span><strong>{single.loops.length}</strong></div>
                    {numField('Fill Opacity', single.fillOpacity ?? 0.16, (v) => updateSingle((c) => { if (c.type === 'region') c.fillOpacity = Math.max(0, Math.min(1, v)); }), 0.05)}
                  </>
                )}

                {single.type === 'tolerance' && (() => {
                  const MC_CHAR: Record<string, string> = { M: 'Ⓜ', L: 'Ⓛ', S: 'Ⓢ', P: 'Ⓟ' };
                  const patchTol = (
                    mutator: (c: Extract<CadEntity, { type: 'tolerance' }>) => void,
                    field: 'symbol' | 'tolerance' | 'datum1' | 'datum2' | 'datum3',
                  ) => {
                    updateSingle((c) => {
                      if (c.type !== 'tolerance') return;
                      mutator(c);
                      if (c.rawRows && c.rawRows.length > 0) {
                        const rows = c.rawRows.map((r) => [...r]);
                        const row0 = rows[0] ?? [];
                        const datumOffset = row0.length >= 6 ? 3 : 2;
                        const ensureCell = (idx: number) => {
                          while (row0.length <= idx) row0.push('');
                        };
                        if (field === 'symbol') {
                          ensureCell(0);
                          row0[0] = GDT_SYMBOL_CHAR[c.symbol] ?? '';
                        } else if (field === 'tolerance') {
                          ensureCell(1);
                          const mc = c.materialCondition ? (MC_CHAR[c.materialCondition.toUpperCase()] ?? '') : '';
                          row0[1] = `${c.diameterSymbol ? '⌀' : ''}${c.toleranceValue}${mc}`;
                        } else if (field === 'datum1') {
                          ensureCell(datumOffset);
                          row0[datumOffset] = c.datum1 ?? '';
                        } else if (field === 'datum2') {
                          ensureCell(datumOffset + 1);
                          row0[datumOffset + 1] = c.datum2 ?? '';
                        } else if (field === 'datum3') {
                          ensureCell(datumOffset + 2);
                          row0[datumOffset + 2] = c.datum3 ?? '';
                        }
                        rows[0] = row0;
                        c.rawRows = rows;
                      }
                    });
                  };
                  return (
                    <>
                      <div className="prop-row">
                        <label>GD&T Symbol</label>
                        <select
                          value={single.symbol}
                          onChange={(e) => patchTol((c) => { c.symbol = e.target.value as GdtSymbol; }, 'symbol')}
                        >
                          {(Object.keys(GDT_SYMBOL_CHAR) as GdtSymbol[]).map((sym) => (
                            <option key={sym} value={sym}>{GDT_SYMBOL_CHAR[sym]} {sym}</option>
                          ))}
                        </select>
                      </div>
                      <div className="prop-row">
                        <label>Tolerance</label>
                        <input type="text" value={single.toleranceValue} onChange={(e) => patchTol((c) => { c.toleranceValue = e.target.value; }, 'tolerance')} />
                      </div>
                      <div className="prop-row">
                        <label>Diameter Ø</label>
                        <input type="checkbox" checked={single.diameterSymbol} onChange={(e) => patchTol((c) => { c.diameterSymbol = e.target.checked; }, 'tolerance')} />
                      </div>
                      <div className="prop-row">
                        <label>Datum 1</label>
                        <input type="text" value={single.datum1 ?? ''} onChange={(e) => patchTol((c) => { c.datum1 = e.target.value.toUpperCase() || undefined; }, 'datum1')} />
                      </div>
                      <div className="prop-row">
                        <label>Datum 2</label>
                        <input type="text" value={single.datum2 ?? ''} onChange={(e) => patchTol((c) => { c.datum2 = e.target.value.toUpperCase() || undefined; }, 'datum2')} />
                      </div>
                      <div className="prop-row">
                        <label>Datum 3</label>
                        <input type="text" value={single.datum3 ?? ''} onChange={(e) => patchTol((c) => { c.datum3 = e.target.value.toUpperCase() || undefined; }, 'datum3')} />
                      </div>
                      {numField('Height', single.height, (v) => updateSingle((c) => { if (c.type === 'tolerance' && v > 1) c.height = v; }))}
                    </>
                  );
                })()}

                {single.type === 'arctext' && (
                  <>
                    <div className="prop-row">
                      <label>Text</label>
                      <input type="text" value={single.text} onChange={(e) => updateSingle((c) => { if (c.type === 'arctext') c.text = e.target.value; })} />
                    </div>
                    <div className="prop-row">
                      <label>Side</label>
                      <select value={single.side} onChange={(e) => updateSingle((c) => { if (c.type === 'arctext') c.side = e.target.value as 'convex' | 'concave'; })}>
                        <option value="convex">Convex (Outside)</option>
                        <option value="concave">Concave (Inside)</option>
                      </select>
                    </div>
                    {numField('Height', single.height, (v) => updateSingle((c) => { if (c.type === 'arctext' && v > 0.5) c.height = v; }))}
                    {numField('Offset', single.offsetFromArc ?? 0, (v) => updateSingle((c) => { if (c.type === 'arctext') c.offsetFromArc = v; }))}
                  </>
                )}

                {single.type === 'xref' && (
                  <>
                    <div className="prop-kv"><span>Xref</span><strong>{single.name}</strong></div>
                    <div className="prop-kv"><span>File</span><strong>{single.fileName}</strong></div>
                    <div className="prop-row">
                      <label>Loaded</label>
                      <input type="checkbox" checked={single.loaded} onChange={(e) => updateSingle((c) => { if (c.type === 'xref') c.loaded = e.target.checked; })} />
                    </div>
                    {numField('Opacity', single.opacity ?? 0.5, (v) => updateSingle((c) => { if (c.type === 'xref') c.opacity = Math.max(0.1, Math.min(1, v)); }), 0.1)}
                    <div className="prop-kv"><span>Clipped</span><strong>{single.clipPolygon?.length ? 'Yes' : 'No'}</strong></div>
                  </>
                )}

                {single.type === 'image' && (
                  <>
                    <div className="prop-kv"><span>Image</span><strong>{single.name}</strong></div>
                    {numField('Width', single.width, (v) => updateSingle((c) => { if (c.type === 'image' && v > 1) c.width = v; }))}
                    {numField('Height', single.height, (v) => updateSingle((c) => { if (c.type === 'image' && v > 1) c.height = v; }))}
                    {numField('Rotation °', single.rotation * RAD2DEG, (v) => updateSingle((c) => { if (c.type === 'image') c.rotation = v * DEG2RAD; }))}
                    {numField('Opacity', single.opacity, (v) => updateSingle((c) => { if (c.type === 'image') c.opacity = Math.max(0.05, Math.min(1, v)); }), 0.1)}
                  </>
                )}

                {single.type === 'pdfunderlay' && (
                  <>
                    <div className="prop-kv"><span>PDF File</span><strong>{single.fileName}</strong></div>
                    <div className="prop-row">
                      <label>Page (1–{single.pageCount})</label>
                      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <button
                          type="button"
                          className="mini-btn"
                          aria-label="Previous PDF page"
                          disabled={singleLocked || single.pageNumber <= 1}
                          onClick={() =>
                            updateSingle((c) => {
                              if (c.type === 'pdfunderlay') {
                                const p = Math.max(1, c.pageNumber - 1);
                                c.pageNumber = p;
                                const dim = c.pageDimensions?.[p - 1];
                                if (dim) { c.width = dim.width; c.height = dim.height; }
                              }
                            })
                          }
                        >
                          ‹
                        </button>
                        <DraftNumberInput
                          value={single.pageNumber}
                          step={1}
                          onCommit={(v) => {
                            const p = Math.max(1, Math.min(single.pageCount, Math.floor(v || 1)));
                            updateSingle((c) => {
                              if (c.type === 'pdfunderlay') {
                                c.pageNumber = p;
                                const dim = c.pageDimensions?.[p - 1];
                                if (dim) { c.width = dim.width; c.height = dim.height; }
                              }
                            });
                          }}
                        />
                        <button
                          type="button"
                          className="mini-btn"
                          aria-label="Next PDF page"
                          disabled={singleLocked || single.pageNumber >= single.pageCount}
                          onClick={() =>
                            updateSingle((c) => {
                              if (c.type === 'pdfunderlay') {
                                const p = Math.min(c.pageCount, c.pageNumber + 1);
                                c.pageNumber = p;
                                const dim = c.pageDimensions?.[p - 1];
                                if (dim) { c.width = dim.width; c.height = dim.height; }
                              }
                            })
                          }
                        >
                          ›
                        </button>
                      </div>
                    </div>
                    {numField('Scale', single.scale, (v) => updateSingle((c) => { if (c.type === 'pdfunderlay' && v > 1e-4) c.scale = v; }), 0.1)}
                    {numField('Rotation °', single.rotation * RAD2DEG, (v) => updateSingle((c) => { if (c.type === 'pdfunderlay') c.rotation = v * DEG2RAD; }))}
                    {numField('Opacity', single.opacity, (v) => updateSingle((c) => { if (c.type === 'pdfunderlay') c.opacity = Math.max(0.05, Math.min(1, v)); }), 0.1)}
                    <div className="prop-row">
                      <label>Show Frame</label>
                      <input type="checkbox" checked={single.showFrame} onChange={(e) => updateSingle((c) => { if (c.type === 'pdfunderlay') c.showFrame = e.target.checked; })} />
                    </div>
                    <div className="prop-row">
                      <label>OSNAP Enabled</label>
                      <input type="checkbox" checked={single.snapEnabled} onChange={(e) => updateSingle((c) => { if (c.type === 'pdfunderlay') c.snapEnabled = e.target.checked; })} />
                    </div>
                    {single.clipPolygon && single.clipPolygon.length >= 3 && (
                      <div className="prop-row">
                        <label>Clip Boundary</label>
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => updateSingle((c) => { if (c.type === 'pdfunderlay') c.clipPolygon = undefined; })}
                        >
                          Remove Clip
                        </button>
                      </div>
                    )}
                  </>
                )}

                {single.groupId && (
                  <div className="prop-kv"><span>Group</span><strong>{single.groupId}</strong></div>
                )}
                </fieldset>
              </div>
            )}

            {/* COMPUTED MEASUREMENTS */}
            {metrics && Object.keys(metrics).length > 0 && (
              <div className="prop-section">
                <div className="prop-section-title">Measurements ({doc.settings.units})</div>
                {metrics.length !== undefined && <div className="prop-kv"><span>Length</span><strong>{metrics.length.toFixed(prec)}</strong></div>}
                {metrics.perimeter !== undefined && <div className="prop-kv"><span>Perimeter</span><strong>{metrics.perimeter.toFixed(prec)}</strong></div>}
                {metrics.area !== undefined && <div className="prop-kv"><span>Area</span><strong>{metrics.area.toFixed(prec)} {doc.settings.units}²</strong></div>}
                {metrics.angleDeg !== undefined && <div className="prop-kv"><span>Angle</span><strong>{metrics.angleDeg.toFixed(2)}°</strong></div>}
                {metrics.deltaX !== undefined && <div className="prop-kv"><span>Delta X</span><strong>{metrics.deltaX.toFixed(prec)}</strong></div>}
                {metrics.deltaY !== undefined && <div className="prop-kv"><span>Delta Y</span><strong>{metrics.deltaY.toFixed(prec)}</strong></div>}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
});
