import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { DEG2RAD, HatchPatternName, RAD2DEG } from '@geom/index';
import {
  ALL_LINETYPES,
  applyInsertAttributeValues,
  getInsertAttributeRows,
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
  followInsertPlacement,
  GDT_SYMBOL_CHAR,
  GdtSymbol,
  InsertEntity,
  getEntityMetrics,
  getLayer,
  isEntityLocked,
  LinetypeName,
  sanitizeCustomProperties,
  STANDARD_LINEWEIGHTS,
  normalizeHyperlinkUrl,
  stretchParamAxis,
  type DoubleClickEdit,
} from '@core/index';
import { evaluateTableFormulas, exportTableToCsv } from '@scripting/index';
import { isCamPartCandidate, isContourInsideAnother } from '@cam/index';
import { isOpeningBlockInsert, selectedWireConnection, selectedWireNumbers } from '@niche/index';
import { AttributeValuesEditor } from './BlockXrefPanels';
import { useUiI18n } from './UiLanguageContext';
import { trFmt } from '@core/i18n';
import { formatImageLength, imageHeightForWidth, isImageStretched } from '@core/imageSize';
import { useImagePixelSize } from './useImagePixelSize';
import { spaceEntities } from '@core/spaceEntities';
import { dockCloseTitle } from './dockCloseTitle';
import { CommitNumberInput } from './NumberInput';

/**
 * Commit numeric property edits on blur / Enter / arrow step so typing "125" creates 1 undo entry, not 3!
 * "12,5" and "12.5" give 12.5 in every UI language; Escape and an empty or unfinished field keep the stored value.
 */
const DraftNumberInput: React.FC<{
  value: number;
  step: number;
  label?: string;
  disabled?: boolean;
  /** Degrees (Rotation °, Start Deg, Grain (°)): 45-1/2 is never read as a fraction there. */
  angle?: boolean;
  onCommit: (v: number) => void;
}> = ({ value, step, label, disabled, angle, onCommit }) => (
  <CommitNumberInput
    aria-label={label}
    step={step}
    disabled={disabled}
    angle={angle}
    value={Number(value.toFixed(4))}
    cancelOnEscape
    onCommit={(v) => {
      if (v !== null && Math.abs(v - value) > 1e-9) onCommit(v);
    }}
  />
);

/**
 * A text field that keeps what is typed until Enter (Ctrl+Enter in a multiline field) or until the field is left, so a
 * typed word is one undo step; Esc leaves the field without a change (dobbeltklik-redigerer-01). `editField` names
 * the field for a double-click on the drawing, which puts the cursor here.
 */
const DraftTextField: React.FC<{
  value: string;
  onCommit: (v: string) => void;
  /** A text box with `rows` lines (else a one-line field). */
  rows?: number;
  /** Enter starts a new line (a multiline text); Ctrl+Enter saves. */
  multiline?: boolean;
  editField?: string;
  id?: string;
  title?: string;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
}> = ({ value, onCommit, rows, multiline, editField, id, title, placeholder, ariaLabel, disabled }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelRef = useRef(false);
  // The typed text is saved before anything can lose it, even without a blur: when the field goes away (its object
  // or drawing changed), on Ctrl+S, and when the page closes (dobbeltklik-redigerer-02).
  const live = useRef<{ draft: string | null; value: string; onCommit: (v: string) => void }>({ draft: null, value, onCommit });
  live.current.value = value;
  live.current.onCommit = onCommit;
  const flush = () => {
    const { draft: typed, value: saved, onCommit: commit } = live.current;
    live.current.draft = null;
    if (!cancelRef.current && typed !== null && typed !== saved) commit(typed);
  };
  const flushNow = () => flushSync(() => { flush(); setDraft(null); });
  useEffect(() => () => flush(), []);
  const pending = draft !== null && draft !== value;
  useEffect(() => {
    if (!pending) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      flushNow();
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [pending]);
  const common = {
    id,
    title,
    placeholder,
    disabled,
    'aria-label': ariaLabel,
    'data-dblclick-field': editField,
    value: draft ?? value,
    onFocus: () => {
      cancelRef.current = false;
    },
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      live.current.draft = e.target.value;
      setDraft(e.target.value);
    },
    onBlur: () => {
      flush();
      cancelRef.current = false;
      setDraft(null);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // Ctrl+S saves the drawing with the typed text in it; the field keeps the cursor.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        flushNow();
      } else if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.currentTarget.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelRef.current = true;
        e.currentTarget.blur();
      }
    },
  };
  return rows ? <textarea rows={rows} {...common} /> : <input type="text" {...common} />;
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
  /** A double-click on the drawing: put the cursor in this object's field (a new `nonce` asks again). */
  editFocusRequest?: { id: string; edit: DoubleClickEdit; nonce: number } | null;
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
  editFocusRequest = null,
}) => {
  const { tr } = useUiI18n();
  const panelRef = useRef<HTMLElement>(null);
  const handledFocusRef = useRef<number | null>(null);
  // A click on the word next to a checkbox (Closed, Bold, End Caps …) works like a click on the box.
  const checkUid = useId();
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
      setPropNotice(trFmt("Field name \"{v0}\" is reserved and cannot be used.", { v0: key }, uiLang));
      return;
    }
    const existing = doc.customProperties ?? {};
    if (!Object.prototype.hasOwnProperty.call(existing, key) && Object.keys(existing).length >= CUSTOM_PROPERTY_MAX_COUNT) {
      setPropNotice(
        trFmt("Maximum of {v0} custom properties reached.", { v0: CUSTOM_PROPERTY_MAX_COUNT }, uiLang),
      );
      return;
    }
    const next = sanitizeCustomProperties({ ...existing, [key]: newPropVal });
    onUpdateCustomProperties(next);
    setNewPropKey('');
    setNewPropVal('');
    setPropNotice(null);
  };
  const wire = useMemo(() => selectedWireConnection(doc, selectedIds), [doc, selectedIds]);
  const wireNumbers = useMemo(() => selectedWireNumbers(doc, selectedIds), [doc, selectedIds]);
  // The objects of the space the selection belongs to: on a layout, the sheet's own objects (a title block).
  const spaceObjects = spaceEntities(doc);
  const selected = useMemo(
    () => (selectedIds.size === 0 ? [] : spaceObjects.filter((e) => selectedIds.has(e.id))),
    [spaceObjects, selectedIds],
  );
  const single = selected.length === 1 ? selected[0] : null;
  const field = single?.type === 'text' ? blockEditorFields?.get(single.id) : undefined;
  const hasSelectedField = selected.some((entity) => blockEditorFields?.has(entity.id));
  const prec = doc.settings.precision;
  const singleLocked = single ? isEntityLocked(single, doc) : false;
  const imagePixels = useImagePixelSize(single?.type === 'image' ? single.dataUrl : null);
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

  // The layer as the layer table spells it: a file may name it "Walls" for the layer WALLS (laymrg-retning-01).
  const layerShown = commonVal((e) => getLayer(doc, e.layer).name);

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

  /** Insert X, Y, rotation and scale: imported attribute text keeps its place on the block (#176). */
  const updateInsertPlacement = (fn: (copy: InsertEntity) => void) => updateSingle((c) => {
    if (c.type !== 'insert') return;
    const before = cloneEntity(c);
    fn(c);
    const after = followInsertPlacement(before, c);
    if (after !== c) c.attributeOverrides = after.attributeOverrides;
  });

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

  const numField = (label: string, val: number, onChange: (n: number) => void, step = 1, title?: string) => {
    const shown = tr(label, 'prop');
    return (
      <div className="prop-row" key={label} title={title}>
        <label>{shown}</label>
        <DraftNumberInput value={val} step={step} label={shown} disabled={singleLocked} angle={/°|\bDeg$/.test(label)} onCommit={onChange} />
      </div>
    );
  };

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

  // A double-click on the drawing: the cursor goes into the object's field with its text selected, so typing replaces
  // it. Once per request; the panel may just have opened, so the field is looked for over a few frames.
  useEffect(() => {
    const req = editFocusRequest;
    if (!req || handledFocusRef.current === req.nonce || single?.id !== req.id) return undefined;
    const name = req.edit.kind === 'cell' ? `cell-${req.edit.row}-${req.edit.col}` : req.edit.kind === 'field' ? req.edit.field : null;
    if (!name) return undefined;
    handledFocusRef.current = req.nonce;
    let raf = 0;
    let tries = 0;
    const put = () => {
      const el = panelRef.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-dblclick-field="${name}"]`);
      if (el && !el.disabled) {
        el.focus({ preventScroll: true });
        el.select();
        el.scrollIntoView({ block: 'nearest' });
      } else if (++tries < 6) {
        raf = requestAnimationFrame(put);
      }
    };
    put();
    return () => cancelAnimationFrame(raf);
  }, [editFocusRequest, single?.id]);

  return (
    <aside
      ref={panelRef}
      className={`cad-dock-panel ${dockSide}-dock props-dock${dockFlyout ? ' dock-flyout' : ''}`}
      data-side-panel="props"
      aria-label={tr("Properties")}
      tabIndex={-1}
    >
      <div className="dock-header">
        <span className="dock-title">{tr("Properties Inspector")}</span>
        <div className="dock-header-actions">
          {dockControls}
          <button
            type="button"
            className="dock-close"
            onClick={onClose}
            title={dockCloseTitle(tr("Properties"), uiLang, 'Ctrl+1')}
            aria-label={tr("Close Properties")}
          >
            ✕
          </button>
        </div>
      </div>

      <div className="dock-body">
        {selected.length === 0 ? (
          <div className="prop-empty">
            <div className="prop-section-title">{tr("Drawing Overview")}</div>
            <div className="prop-kv"><span>{tr("Drawing")}</span><strong>{doc.name}</strong></div>
            <div className="prop-kv"><span>{tr("Entities")}</span><strong>{doc.entities.length}</strong></div>
            <div className="prop-kv"><span>{tr("Layers")}</span><strong>{doc.layers.length}</strong></div>
            <div className="prop-kv"><span>{tr("Blocks")}</span><strong>{Object.keys(doc.blocks).length}</strong></div>
            <div className="prop-kv"><span>{tr("Constraints")}</span><strong>{doc.constraints?.length ?? 0}</strong></div>
            <div className="prop-kv"><span>{tr("Parameters")}</span><strong>{doc.parameters?.length ?? 0}</strong></div>
            <div className="prop-kv"><span>{tr("Units")}</span><strong>{doc.settings.units}</strong></div>
            <div className="prop-kv"><span>{tr("Grid Spacing")}</span><strong>{doc.settings.gridSpacing}</strong></div>

            <div className="prop-section" style={{ marginTop: 10 }} data-testid="doc-custom-properties">
              <div className="prop-section-title">
                {tr("Custom Properties")}
              </div>
              {customPropEntries.length === 0 ? (
                <p className="prop-hint" style={{ margin: '4px 0 8px' }}>
                  {tr("No custom properties yet. Split Parts or add free metadata fields (e.g. Material, Quantity, PartInfo).")}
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
                              aria-label={`${tr("Property")} ${k}`}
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
                              title={trFmt("Remove property \"{v0}\"", { v0: k }, uiLang)}
                              aria-label={trFmt("Remove {v0}", { v0: k }, uiLang)}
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
                    placeholder={tr("Field name")}
                    value={newPropKey}
                    onChange={(e) => setNewPropKey(e.target.value)}
                    aria-label={tr("New custom property name")}
                  />
                  <input
                    type="text"
                    maxLength={CUSTOM_PROPERTY_MAX_VALUE_LEN}
                    placeholder={tr("Value")}
                    value={newPropVal}
                    onChange={(e) => setNewPropVal(e.target.value)}
                    aria-label={tr("New custom property value")}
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
                    + {tr("Add")}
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
              {tr("Click any object or drag a selection box (Left→Right = Blue Window, Right→Left = Green Crossing) to inspect & edit exact geometry.")}
            </p>
          </div>
        ) : field && single?.type === 'text' ? (
          <div className="prop-section" data-testid="bedit-field-properties">
            <div className="prop-section-title">{tr("Block Field")}</div>
            <div className="prop-kv"><span>{tr("Field name")}</span><strong>{field.tag}</strong></div>
            {textGeometryFields(single, 0)}
            <p className="prop-hint">
              {tr("Move the field with its canvas grip. Use Edit Values on an inserted block to change its value.")}
            </p>
          </div>
        ) : hasSelectedField ? (
          <p className="prop-hint">
            {tr("Select one field to edit its position, height and rotation.")}
          </p>
        ) : (
          <>
            <div className="prop-selection-header">
              <strong>
                {single ? single.type.toUpperCase() : trFmt("Selection ({v0})", { v0: selected.length }, uiLang)}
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
                  <option value="ALL">{tr("All (")}{selected.length})</option>
                  {Array.from(typeCounts.entries()).map(([t, c]) => (
                    <option key={t} value={t}>
                      {tr("Filter:")} {t.toUpperCase()} ({c})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {wire && (
              <div className="prop-kv" data-testid="wire-properties">
                <strong>{wire.number}</strong>
                <span>{wire.from} → {wire.to}</span>
              </div>
            )}
            {wireNumbers.length > 1 && (
              <div className="prop-kv" data-testid="wire-properties-multi">
                <strong>{wireNumbers.length} {tr("wires")}</strong>
                <span>{wireNumbers.slice(0, 4).join(', ')}{wireNumbers.length > 4 ? '…' : ''}</span>
              </div>
            )}
            {/* GENERAL PROPERTIES */}
            {anyLocked && (
              <div className="prop-hint" style={{ color: 'var(--amber)', marginBottom: 6 }}>
                🔒 {allLocked ? tr('Selected object is on a locked layer (read-only).') : tr('Some selected objects are on locked layers and will be skipped.')}
              </div>
            )}
            <div className="prop-section">
              <div className="prop-section-title">{tr("General")}</div>

              <div className="prop-row">
                <label>{tr("Layer")}</label>
                <select
                  aria-label={tr("Layer")}
                  data-testid="props-layer"
                  disabled={allLocked}
                  value={String(layerShown)}
                  onChange={(e) => {
                    const layer = e.target.value;
                    if (layer === '*VARIES*') return;
                    updateUnlockedSelected((ent) => ({ ...ent, layer }));
                  }}
                >
                  {layerShown === '*VARIES*' && <option value="*VARIES*">{tr("*Varies*")}</option>}
                  {doc.layers.map((l) => (
                    <option key={l.name} value={l.name}>{l.name}</option>
                  ))}
                </select>
              </div>

              <div className="prop-row">
                <label>{tr("Color")}</label>
                <select
                  disabled={allLocked}
                  value={String(commonVal((e) => e.color))}
                  onChange={(e) => {
                    const color = e.target.value;
                    if (color === '*VARIES*') return;
                    updateUnlockedSelected((ent) => ({ ...ent, color, colorAci: undefined, colorTrueColor: undefined }));
                  }}
                >
                  {commonVal((e) => e.color) === '*VARIES*' && <option value="*VARIES*">{tr("*Varies*")}</option>}
                  <option value="BYLAYER">{tr("ByLayer")}</option>
                  <option value="BYBLOCK">{tr("ByBlock")}</option>
                  {CAD_SWATCH_PALETTE.map((sw) => (
                    <option key={sw.hex} value={sw.hex}>{uiLang === 'da' ? sw.nameDa : sw.name}</option>
                  ))}
                </select>
              </div>

              <div className="prop-row">
                <label>{tr("Linetype")}</label>
                <select
                  disabled={allLocked}
                  value={String(commonVal((e) => e.linetype))}
                  onChange={(e) => {
                    const lt = e.target.value as LinetypeName;
                    if ((lt as string) === '*VARIES*') return;
                    updateUnlockedSelected((ent) => ({ ...ent, linetype: lt }));
                  }}
                >
                  {commonVal((e) => e.linetype) === '*VARIES*' && <option value="*VARIES*">{tr("*Varies*")}</option>}
                  <option value="BYLAYER">{tr("ByLayer")}</option>
                  {ALL_LINETYPES.map((lt) => (
                    <option key={lt} value={lt}>{lt}</option>
                  ))}
                </select>
              </div>

              {doc.plotStyleMode === 'stb' && (doc.stbTable?.length ?? 0) > 0 && (
                <div className="prop-row">
                  <label>{tr("Plot Style")}</label>
                  <select
                    disabled={allLocked}
                    value={String(commonVal((e) => e.plotStyleName ?? 'BYLAYER'))}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '*VARIES*') return;
                      updateUnlockedSelected((ent) => ({ ...ent, plotStyleName: val === 'BYLAYER' ? undefined : val }));
                    }}
                  >
                    {commonVal((e) => e.plotStyleName ?? 'BYLAYER') === '*VARIES*' && <option value="*VARIES*">{tr("*Varies*")}</option>}
                    <option value="BYLAYER">{tr("ByLayer")}</option>
                    {(doc.stbTable ?? []).map((st) => (
                      <option key={st.name} value={st.name}>{st.name}</option>
                    ))}
                  </select>
                </div>
              )}

              <div className="prop-row">
                <label>{tr("Lineweight")}</label>
                <select
                  disabled={allLocked}
                  value={String(commonVal((e) => e.lineweight))}
                  onChange={(e) => {
                    const lw = parseFloat(e.target.value);
                    if (Number.isNaN(lw)) return;
                    updateUnlockedSelected((ent) => ({ ...ent, lineweight: lw }));
                  }}
                >
                  {commonVal((e) => e.lineweight) === '*VARIES*' && <option value="*VARIES*">{tr("*Varies*")}</option>}
                  <option value="-1">{tr("ByLayer")}</option>
                  {STANDARD_LINEWEIGHTS.map((w) => (
                    <option key={w} value={w}>{w.toFixed(2)} mm</option>
                  ))}
                </select>
              </div>

              {single && numField('LT Scale', single.ltscale, (v) => updateSingle((c) => { c.ltscale = Math.max(0.05, v); }), 0.1)}
              {single && numField('Transp %', Math.round((single.transparency ?? 0) * 100), (v) => updateSingle((c) => { c.transparency = Math.max(0, Math.min(0.9, v / 100)); }), 5)}
              {single && (
                <div className="prop-row">
                  <label htmlFor={`${checkUid}-1`}>{tr("Annotative")}</label>
                  <input
                    id={`${checkUid}-1`}
                    type="checkbox"
                    disabled={singleLocked}
                    checked={!!single.annotative}
                    onChange={(e) => updateSingle((c) => { c.annotative = e.target.checked; })}
                  />
                </div>
              )}
              {single && single.type === 'insert' && (doc.blocks[single.blockName]?.dynamicParams?.length ?? 0) > 0 && (
                <fieldset disabled={singleLocked} className="prop-section" style={{ marginTop: 6, border: 'none', padding: 0 }}>
                  <div className="prop-section-title">{tr("Dynamic Block")}</div>
                  {doc.blocks[single.blockName].dynamicParams!.map((param) => {
                    if (param.kind === 'flip') {
                      const isY = param.axis === 'y';
                      return (
                        <div className="prop-row" key={param.id}>
                          <label htmlFor={`${checkUid}-2-${param.id}`}>{tr(param.name, 'dynamicParam')}</label>
                          <input
                            id={`${checkUid}-2-${param.id}`}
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
                            `${tr(param.name, 'dynamicParam')}${openingSize ? '' : ' offset'} (${doc.settings.units})`,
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
              {single && single.type === 'insert' && (doc.blocks[single.blockName]?.attDefs?.length ?? 0) === 0 && getInsertAttributeRows(single, doc).length === 0 && onAddBlockField && (
                <div className="prop-section" style={{ marginTop: 6 }}>
                  <div className="prop-section-title">{tr("Block Attributes")}</div>
                  <p className="prop-hint" style={{ margin: '2px 0 4px' }}>
                    "{single.blockName}{tr("\" has no fields (e.g. a seat number) yet.")}
                  </p>
                  <button type="button" className="mini-btn" data-testid="props-add-field-btn" disabled={singleLocked} onClick={onAddBlockField}>
                    {tr("+ Add Field…")}
                  </button>
                </div>
              )}
              {single && single.type === 'insert' && ((doc.blocks[single.blockName]?.attDefs?.length ?? 0) > 0 || getInsertAttributeRows(single, doc).length > 0) && (
                <fieldset disabled={singleLocked} className="prop-section" style={{ marginTop: 6, border: 'none', padding: 0 }}>
                  <div className="prop-section-title">{tr("Block Attributes")}</div>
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
                      {tr("+ Add Field…")}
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
                  <div className="prop-section-title" title={tr("Used by CUTLIST (Output › Cut List). Empty fields use the material and thickness you pick when running CUTLIST.")}>
                    {tr("Cut list part")}
                  </div>
                  <div className="prop-row">
                    <label>{tr("Part name")}</label>
                    <input
                      type="text"
                      placeholder={tr("Panel 1, 2, …")}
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
                    <label>{tr("Quantity")}</label>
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
                    <label title={tr("Direction of the wood grain: 0° = along X, 90° = along Y. Length is measured along the grain.")}>{tr("Grain (°)")}</label>
                    <DraftNumberInput
                      value={single.cutListMeta?.grainAngleDeg ?? 0}
                      step={90}
                      angle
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
                    <label>{tr("Material")}</label>
                    <input
                      type="text"
                      placeholder={tr("(as chosen in CUTLIST)")}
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
                    <label>{tr("Thickness (")}{doc.settings.units})</label>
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
                  <label>{tr("Hyperlink")}</label>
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
                          title={link.url ? trFmt('Open {v0} in a new tab', { v0: link.url }, uiLang) : link.error ?? tr('This link cannot be opened')}
                          aria-label={tr("Open hyperlink")}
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
                <div className="prop-section-title">{tr("Geometry")}</div>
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
                    <div className="prop-kv"><span>{tr("Vertices")}</span><strong>{single.vertices.length}</strong></div>
                    <div className="prop-row">
                      <label htmlFor={`${checkUid}-3`}>{tr("Closed")}</label>
                      <input
                        id={`${checkUid}-3`}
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
                      <label>{tr("Content")}</label>
                      <DraftTextField
                        key={single.id}
                        multiline={single.type === 'mtext'}
                        rows={single.type === 'mtext' ? 3 : 2}
                        editField="content"
                        ariaLabel={tr("Content")}
                        disabled={singleLocked}
                        value={single.text}
                        onCommit={(v) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.text = v; })}
                      />
                    </div>
                    {textGeometryFields(single)}
                    <div className="prop-row">
                      <label>{tr("Font")}</label>
                      <select
                        value={single.fontFamily ?? 'sans'}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.fontFamily = e.target.value as any; })}
                      >
                        <option value="sans">{tr("Sans (Inter/Arial)")}</option>
                        <option value="mono">{tr("Monospace (ISO)")}</option>
                        <option value="serif">{tr("Serif (Roman)")}</option>
                      </select>
                    </div>
                    <div className="prop-row">
                      <label htmlFor={`${checkUid}-4`}>{tr("Bold")}</label>
                      <input id={`${checkUid}-4`} type="checkbox" checked={!!single.bold} onChange={(e) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.bold = e.target.checked; })} />
                    </div>
                  </>
                )}

                {single.type === 'hatch' && (
                  <>
                    <div className="prop-row">
                      <label>{tr("Pattern")}</label>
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
                    <div className="prop-kv"><span>{tr("Dim Type")}</span><strong>{single.dimType.toUpperCase()}</strong></div>
                    <div className="prop-row">
                      <label>{tr("Override")}</label>
                      <DraftTextField
                        key={single.id}
                        editField="override"
                        ariaLabel={tr("Override")}
                        disabled={singleLocked}
                        placeholder={tr("Auto value")}
                        value={single.textOverride ?? ''}
                        onCommit={(v) => updateSingle((c) => { if (c.type === 'dimension') c.textOverride = v || undefined; })}
                      />
                    </div>
                    {numField('Dim Scale', single.dimScale ?? doc.dimStyle.scale, (v) => updateSingle((c) => { if (c.type === 'dimension' && v > 0.05) c.dimScale = v; }), 0.1)}
                  </>
                )}

                {single.type === 'leader' && (
                  <>
                    <div className="prop-row col">
                      <label>{tr("Callout Text")}</label>
                      <DraftTextField
                        key={single.id}
                        editField="callout"
                        ariaLabel={tr("Callout Text")}
                        disabled={singleLocked}
                        value={single.text}
                        onCommit={(v) => updateSingle((c) => { if (c.type === 'leader') c.text = v; })}
                      />
                    </div>
                    {numField('Text Height', single.textHeight, (v) => updateSingle((c) => { if (c.type === 'leader' && v > 0.5) c.textHeight = v; }))}
                  </>
                )}

                {single.type === 'insert' && (
                  <>
                    <div className="prop-kv"><span>{tr("Block Name")}</span><strong>{single.blockName}</strong></div>
                    {numField('Pos X', single.position.x, (v) => updateInsertPlacement((c) => { c.position.x = v; }))}
                    {numField('Pos Y', single.position.y, (v) => updateInsertPlacement((c) => { c.position.y = v; }))}
                    {numField('Scale X', single.scaleX, (v) => updateInsertPlacement((c) => { if (v !== 0) c.scaleX = v; }), 0.1)}
                    {numField('Scale Y', single.scaleY, (v) => updateInsertPlacement((c) => { if (v !== 0) c.scaleY = v; }), 0.1)}
                    {numField('Rotation °', single.rotation * RAD2DEG, (v) => updateInsertPlacement((c) => { c.rotation = v * DEG2RAD; }), 15)}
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
                      <label>{tr("Justify")}</label>
                      <select value={single.justification} onChange={(e) => updateSingle((c) => { if (c.type === 'mline') c.justification = e.target.value as any; })}>
                        <option value="top">{tr("Top")}</option>
                        <option value="zero">{tr("Zero (Center)")}</option>
                        <option value="bottom">{tr("Bottom")}</option>
                      </select>
                    </div>
                    <div className="prop-row">
                      <label htmlFor={`${checkUid}-5`}>{tr("Closed")}</label>
                      <input id={`${checkUid}-5`} type="checkbox" checked={single.closed} onChange={(e) => updateSingle((c) => { if (c.type === 'mline') c.closed = e.target.checked; })} />
                    </div>
                    <div className="prop-row">
                      <label htmlFor={`${checkUid}-6`}>{tr("End Caps")}</label>
                      <input id={`${checkUid}-6`} type="checkbox" checked={single.caps} onChange={(e) => updateSingle((c) => { if (c.type === 'mline') c.caps = e.target.checked; })} />
                    </div>
                  </>
                )}

                {single.type === 'wipeout' && (
                  <div className="prop-row">
                    <label htmlFor={`${checkUid}-7`}>{tr("Show Frame")}</label>
                    <input id={`${checkUid}-7`} type="checkbox" checked={single.showFrame} onChange={(e) => updateSingle((c) => { if (c.type === 'wipeout') c.showFrame = e.target.checked; })} />
                  </div>
                )}

                {single.type === 'table' && (
                  <>
                    <div className="prop-row col">
                      <label htmlFor="prop-table-title">{tr("Title")}</label>
                      <DraftTextField key={single.id} id="prop-table-title" editField="title" disabled={singleLocked} value={single.title ?? ''} title={single.title} onCommit={(v) => updateSingle((c) => { if (c.type === 'table') c.title = v; })} />
                    </div>
                    {numField('Text Height', single.textHeight, (v) => updateSingle((c) => { if (c.type === 'table' && v > 1) c.textHeight = v; }))}
                    <div className="prop-kv"><span>{tr("Grid")}</span><strong>{single.rows} × {single.cols}</strong></div>
                    {single.rows > 8 && <div className="prop-table-preview-note">{tr("Showing the first 8 rows")}</div>}
                    <div key={single.id} className="prop-table-grid" role="region" aria-label={tr("Table cells")} tabIndex={0}>
                      {single.cells.slice(0, 8).map((row, ri) => (
                        <div key={ri} className="prop-table-grid-row">
                          {row.map((val, ci) => {
                            const fKey = `${ri},${ci}`;
                            const display = single.formulas?.[fKey] ?? val;
                            return (
                              <DraftTextField
                                key={ci}
                                editField={`cell-${ri}-${ci}`}
                                ariaLabel={trFmt('Row {v0}, column {v1}', { v0: ri + 1, v1: ci + 1 }, uiLang)}
                                disabled={singleLocked}
                                value={display}
                                onCommit={(nextVal) => {
                                  if (singleLocked) return;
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
                      {tr("Export Table CSV")}
                    </button>
                  </>
                )}

                {single.type === 'spline' && (
                  <>
                    <div className="prop-kv"><span>{tr("Points")}</span><strong>{single.points.length}</strong></div>
                    <div className="prop-row">
                      <label>{tr("Method")}</label>
                      <select
                        value={single.mode ?? 'fit'}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'spline') c.mode = e.target.value as 'fit' | 'cv'; })}
                      >
                        <option value="fit">{tr("Fit Points")}</option>
                        <option value="cv">{tr("NURBS CV")}</option>
                      </select>
                    </div>
                    <div className="prop-row">
                      <label htmlFor={`${checkUid}-8`}>{tr("Closed")}</label>
                      <input id={`${checkUid}-8`} type="checkbox" checked={single.closed} onChange={(e) => updateSingle((c) => { if (c.type === 'spline') c.closed = e.target.checked; })} />
                    </div>
                  </>
                )}

                {single.type === 'gradient' && (
                  <>
                    <div className="prop-row">
                      <label>{tr("Style")}</label>
                      <select
                        value={single.gradientStyle}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'gradient') c.gradientStyle = e.target.value as any; })}
                      >
                        <option value="linear">{tr("Linear")}</option>
                        <option value="radial">{tr("Radial")}</option>
                        <option value="cylindrical">{tr("Cylindrical")}</option>
                        <option value="spherical">{tr("Spherical")}</option>
                      </select>
                    </div>
                    <div className="prop-row">
                      <label>{tr("Color 1")}</label>
                      <input type="color" value={single.color1} onChange={(e) => updateSingle((c) => { if (c.type === 'gradient') c.color1 = e.target.value; })} />
                    </div>
                    <div className="prop-row">
                      <label>{tr("Color 2")}</label>
                      <input type="color" value={single.color2} onChange={(e) => updateSingle((c) => { if (c.type === 'gradient') c.color2 = e.target.value; })} />
                    </div>
                    {numField('Angle °', single.angle, (v) => updateSingle((c) => { if (c.type === 'gradient') c.angle = v; }), 15)}
                    {numField('Opacity', single.opacity ?? 0.65, (v) => updateSingle((c) => { if (c.type === 'gradient') c.opacity = Math.max(0.05, Math.min(1, v)); }), 0.1)}
                  </>
                )}

                {single.type === 'region' && (
                  <>
                    <div className="prop-kv"><span>{tr("Loops")}</span><strong>{single.loops.length}</strong></div>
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
                        <label>{tr("GD&T Symbol")}</label>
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
                        <label>{tr("Tolerance")}</label>
                        <input type="text" value={single.toleranceValue} onChange={(e) => patchTol((c) => { c.toleranceValue = e.target.value; }, 'tolerance')} />
                      </div>
                      <div className="prop-row">
                        <label htmlFor={`${checkUid}-9`}>{tr("Diameter Ø")}</label>
                        <input id={`${checkUid}-9`} type="checkbox" checked={single.diameterSymbol} onChange={(e) => patchTol((c) => { c.diameterSymbol = e.target.checked; }, 'tolerance')} />
                      </div>
                      <div className="prop-row">
                        <label>{tr("Datum 1")}</label>
                        <input type="text" value={single.datum1 ?? ''} onChange={(e) => patchTol((c) => { c.datum1 = e.target.value.toUpperCase() || undefined; }, 'datum1')} />
                      </div>
                      <div className="prop-row">
                        <label>{tr("Datum 2")}</label>
                        <input type="text" value={single.datum2 ?? ''} onChange={(e) => patchTol((c) => { c.datum2 = e.target.value.toUpperCase() || undefined; }, 'datum2')} />
                      </div>
                      <div className="prop-row">
                        <label>{tr("Datum 3")}</label>
                        <input type="text" value={single.datum3 ?? ''} onChange={(e) => patchTol((c) => { c.datum3 = e.target.value.toUpperCase() || undefined; }, 'datum3')} />
                      </div>
                      {numField('Height', single.height, (v) => updateSingle((c) => { if (c.type === 'tolerance' && v > 1) c.height = v; }))}
                    </>
                  );
                })()}

                {single.type === 'arctext' && (
                  <>
                    <div className="prop-row">
                      <label>{tr("Text")}</label>
                      <input type="text" value={single.text} onChange={(e) => updateSingle((c) => { if (c.type === 'arctext') c.text = e.target.value; })} />
                    </div>
                    <div className="prop-row">
                      <label>{tr("Side")}</label>
                      <select value={single.side} onChange={(e) => updateSingle((c) => { if (c.type === 'arctext') c.side = e.target.value as 'convex' | 'concave'; })}>
                        <option value="convex">{tr("Convex (Outside)")}</option>
                        <option value="concave">{tr("Concave (Inside)")}</option>
                      </select>
                    </div>
                    {numField('Height', single.height, (v) => updateSingle((c) => { if (c.type === 'arctext' && v > 0.5) c.height = v; }))}
                    {numField('Offset', single.offsetFromArc ?? 0, (v) => updateSingle((c) => { if (c.type === 'arctext') c.offsetFromArc = v; }))}
                  </>
                )}

                {single.type === 'xref' && (
                  <>
                    <div className="prop-kv"><span>{tr("Xref")}</span><strong>{single.name}</strong></div>
                    <div className="prop-kv"><span>{tr("File")}</span><strong>{single.fileName}</strong></div>
                    <div className="prop-row">
                      <label htmlFor={`${checkUid}-10`}>{tr("Loaded")}</label>
                      <input id={`${checkUid}-10`} type="checkbox" checked={single.loaded} onChange={(e) => updateSingle((c) => { if (c.type === 'xref') c.loaded = e.target.checked; })} />
                    </div>
                    {numField('Opacity', single.opacity ?? 0.5, (v) => updateSingle((c) => { if (c.type === 'xref') c.opacity = Math.max(0.1, Math.min(1, v)); }), 0.1)}
                    <div className="prop-kv"><span>{tr("Clipped")}</span><strong>{single.clipPolygon?.length ? 'Yes' : 'No'}</strong></div>
                  </>
                )}

                {single.type === 'image' && (
                  <>
                    <div className="prop-kv"><span>{tr("Image")}</span><strong>{single.name}</strong></div>
                    {numField('Width', single.width, (v) => updateSingle((c) => { if (c.type === 'image' && v > 1) c.width = v; }))}
                    {numField('Height', single.height, (v) => updateSingle((c) => { if (c.type === 'image' && v > 1) c.height = v; }))}
                    {/* A stretched picture (e.g. from an older version) is put right with one click; nothing changes by itself. */}
                    {imagePixels && (() => {
                      const px = imagePixels;
                      const stretched = isImageStretched(single, px.width, px.height);
                      const fixedHeight = imageHeightForWidth(single.width, px.width, px.height);
                      return (
                        <div className="prop-row" data-testid="prop-image-aspect">
                          <label>{tr('Aspect ratio', 'prop')}</label>
                          {stretched ? (
                            <button
                              type="button"
                              className="mini-btn"
                              data-testid="prop-image-original-aspect"
                              disabled={singleLocked}
                              title={trFmt('The image is stretched. The width stays, and the height becomes {v0} ({v1}×{v2} px).', {
                                v0: formatImageLength(fixedHeight), v1: px.width, v2: px.height,
                              }, uiLang)}
                              onClick={() => updateSingle((c) => {
                                if (c.type === 'image') c.height = imageHeightForWidth(c.width, px.width, px.height);
                              })}
                            >
                              {tr('Original aspect ratio')}
                            </button>
                          ) : (
                            <strong title={`${px.width}×${px.height} px`}>{tr('As in the image')}</strong>
                          )}
                        </div>
                      );
                    })()}
                    {numField('Rotation °', single.rotation * RAD2DEG, (v) => updateSingle((c) => { if (c.type === 'image') c.rotation = v * DEG2RAD; }))}
                    {numField('Opacity', single.opacity, (v) => updateSingle((c) => { if (c.type === 'image') c.opacity = Math.max(0.05, Math.min(1, v)); }), 0.1,
                      tr('On screen the image is dimmed so your lines stay visible. Print, PDF and files use this value.'))}
                  </>
                )}

                {single.type === 'pdfunderlay' && (
                  <>
                    <div className="prop-kv"><span>{tr("PDF File")}</span><strong>{single.fileName}</strong></div>
                    {single.clipPolygon && single.clipPolygon.length >= 3 && (
                      <div className="prop-row">
                        <label>{tr("Clip Boundary")}</label>
                        <button
                          type="button"
                          className="mini-btn"
                          disabled={singleLocked}
                          onClick={() => updateSingle((c) => { if (c.type === 'pdfunderlay') c.clipPolygon = undefined; })}
                        >
                          {tr("Remove Clip")}
                        </button>
                      </div>
                    )}
                    <div className="prop-row">
                      <label>{tr("Page (1–")}{single.pageCount})</label>
                      <div className="pdf-page-controls">
                        <button
                          type="button"
                          className="mini-btn"
                          aria-label={tr("Previous PDF page")}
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
                          label={tr("Page")}
                          disabled={singleLocked}
                          step={1}
                          onCommit={(v) => {
                            const p = Math.max(1, Math.min(single.pageCount, Math.floor(v || 1)));
                            if (p === single.pageNumber) return;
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
                          aria-label={tr("Next PDF page")}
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
                      <label htmlFor={`${checkUid}-11`}>{tr("Show Frame")}</label>
                      <input id={`${checkUid}-11`} type="checkbox" checked={single.showFrame} onChange={(e) => updateSingle((c) => { if (c.type === 'pdfunderlay') c.showFrame = e.target.checked; })} />
                    </div>
                    <div className="prop-row">
                      <label htmlFor={`${checkUid}-12`}>{tr("OSNAP Enabled")}</label>
                      <input id={`${checkUid}-12`} type="checkbox" checked={single.snapEnabled} onChange={(e) => updateSingle((c) => { if (c.type === 'pdfunderlay') c.snapEnabled = e.target.checked; })} />
                    </div>
                  </>
                )}

                {single.groupId && (
                  <div className="prop-kv"><span>{tr("Group")}</span><strong>{single.groupId}</strong></div>
                )}
                </fieldset>
              </div>
            )}

            {/* COMPUTED MEASUREMENTS */}
            {metrics && Object.keys(metrics).length > 0 && (
              <div className="prop-section">
                <div className="prop-section-title">{tr("Measurements (")}{doc.settings.units})</div>
                {metrics.length !== undefined && <div className="prop-kv"><span>{tr("Length")}</span><strong>{metrics.length.toFixed(prec)}</strong></div>}
                {metrics.perimeter !== undefined && <div className="prop-kv"><span>{tr("Perimeter")}</span><strong>{metrics.perimeter.toFixed(prec)}</strong></div>}
                {metrics.area !== undefined && <div className="prop-kv"><span>{tr("Area")}</span><strong>{metrics.area.toFixed(prec)} {doc.settings.units}²</strong></div>}
                {metrics.angleDeg !== undefined && <div className="prop-kv"><span>{tr("Angle")}</span><strong>{metrics.angleDeg.toFixed(2)}°</strong></div>}
                {metrics.deltaX !== undefined && <div className="prop-kv"><span>{tr("Delta X")}</span><strong>{metrics.deltaX.toFixed(prec)}</strong></div>}
                {metrics.deltaY !== undefined && <div className="prop-kv"><span>{tr("Delta Y")}</span><strong>{metrics.deltaY.toFixed(prec)}</strong></div>}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
});
