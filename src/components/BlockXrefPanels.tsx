import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BlockAttributeDef,
  BlockDefinition,
  CadDocument,
  CadEntity,
  DynamicBlockParam,
  findReferenceInsert,
  getInsertAttributeRows,
  inferBlockAttributeTextHeight,
  InsertEntity,
  planAttributeSync,
  removeAttributeDefFromBlock,
  renameAnonymousBlocks,
  syncAllBlockAttributes,
  syncBlockAttributes,
  updateInsertAttributes,
  stretchParamAxis,
} from '@core/index';
import { createPlaceBlockCommandState, type ActiveCommandState } from '../engine/commandRunner';
import {
  createAttDefPlaceState,
  createDynGripPlaceState,
  createWBlockBasePointState,
  createWBlockSelectState,
  type WBlockRequest,
} from '../engine/blockXrefCommands';
import { SymbolSvgPreview } from './SymbolPreview';
import { NumberInput } from './NumberInput';
import { hiddenDwgObjects } from '@export/hiddenDwgSave';
import { useUiI18n } from './UiLanguageContext';

/**
 * Block Editor, Attributes & XREF panels (preview group `advanced_blocks_xref`).
 * One shared attribute-value editor is used by BOTH the ATTEDIT dialog and the Properties panel, so the
 * two places always show the same fields (including fields a copy has no ATTRIB for yet) and behave the same.
 */

// ---------------------------------------------------------------------------
// Shared attribute value editor (ATTEDIT dialog + Properties panel)
// ---------------------------------------------------------------------------

export interface AttributeValuesEditorProps {
  doc: CadDocument;
  insert: InsertEntity;
  disabled?: boolean;
  /** Write values onto this one copy (ONE undo step per edit). Missing fields are added automatically. */
  onCommit: (attrs: Record<string, string>) => void;
  /** Optional one-click "sync every copy of this block" (shown only when some copies are out of date). */
  onSyncBlock?: (blockName: string) => void;
  autoFocus?: boolean;
  /** Save drafts when focus leaves the editor (Properties panel). Off in the ATTEDIT dialog: Save/Enter only. */
  commitOnBlur?: boolean;
}

export const AttributeValuesEditor: React.FC<AttributeValuesEditorProps> = ({
  doc,
  insert,
  disabled,
  onCommit,
  onSyncBlock,
  autoFocus,
  commitOnBlur = true,
}) => {
  const { tr } = useUiI18n();
  const rows = useMemo(() => getInsertAttributeRows(insert, doc), [insert, doc]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const cancelBlurRef = useRef(false);

  // A different copy (or an external change) resets unsaved drafts.
  useEffect(() => {
    setDrafts({});
  }, [insert.id]);

  const outdatedCount = useMemo(() => {
    if (!onSyncBlock) return 0;
    const plan = planAttributeSync(doc, [insert.blockName]);
    return plan[0]?.outdatedInsertIds.length ?? 0;
  }, [doc, insert.blockName, onSyncBlock]);

  if (rows.length === 0 && (doc.blocks[insert.blockName]?.attDefs?.length ?? 0) > 0) {
    // An opened copy without values for the block's fields shows no text, as in the file.
    return (
      <div className="attr-values-editor" data-testid="attr-values-editor">
        <p className="prop-hint" data-testid="attr-values-none-on-copy">{tr("This copy has no values for the block's fields, so it shows none.")}</p>
        {onSyncBlock && outdatedCount > 0 && (
          <button type="button" className="mini-btn" data-testid="attr-sync-block-btn" disabled={disabled} onClick={() => onSyncBlock(insert.blockName)}
            title={tr("Give every copy of this block the same fields as the block definition (ATTSYNC)")}>
            {outdatedCount === 1 ? 'Sync 1 copy' : `Sync ${outdatedCount} copies`} {tr("of \"")}{insert.blockName}"
          </button>
        )}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <p className="prop-hint" data-testid="attr-values-empty">
        {tr("Block \"")}{insert.blockName}{tr("\" has no fields yet. Add one with")} <strong>{tr("Place Field on Canvas")}</strong> (Insert › Add Field).
      </p>
    );
  }

  const dirtyTags = rows.filter((r) => drafts[r.tag] !== undefined && drafts[r.tag] !== r.value).map((r) => r.tag);
  const commit = () => {
    if (dirtyTags.length === 0) {
      setDrafts({});
      return;
    }
    const attrs: Record<string, string> = {};
    for (const tag of dirtyTags) attrs[tag] = drafts[tag];
    onCommit(attrs);
    setDrafts({});
  };
  const cancel = () => setDrafts({});
  const missing = rows.filter((r) => r.missing);

  return (
    <div className="attr-values-editor" data-testid="attr-values-editor">
      {rows.map((r, idx) => (
        <div className="prop-row" key={r.tag}>
          <label htmlFor={`attv-${insert.id}-${idx}`} title={r.prompt || r.tag}>
            {r.tag}
            {r.invisible ? ' (hidden)' : ''}
            {r.extra ? tr(" (no field in block)") : ''}
            {r.constant ? tr(" (constant)") : ''}
          </label>
          <input
            id={`attv-${insert.id}-${idx}`}
            // The dialog focuses this on open and selects it, so typing "4" replaces the "?" default directly.
            data-autofocus={idx === 0 && autoFocus ? 'select' : undefined}
            type="text"
            disabled={disabled || r.constant}
            title={r.constant ? tr("A constant field has the same value on every copy. Change it in the block.") : undefined}
            data-testid={`attr-value-${r.tag}`}
            placeholder={r.prompt || r.defaultValue}
            value={drafts[r.tag] ?? r.value}
            onFocus={() => {
              cancelBlurRef.current = false;
            }}
            onChange={(e) => {
              const v = e.target.value;
              setDrafts((prev) => ({ ...prev, [r.tag]: v }));
            }}
            onBlur={(e) => {
              if (cancelBlurRef.current) {
                cancelBlurRef.current = false;
                return;
              }
              // Moving between fields (or Tab to Save/Cancel) keeps the drafts → one undo step for the whole edit.
              const next = e.relatedTarget as Node | null;
              if (next && e.currentTarget.closest('.attr-values-editor')?.contains(next)) return;
              if (commitOnBlur) commit();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commit();
              } else if (e.key === 'Escape' && dirtyTags.length > 0) {
                e.preventDefault();
                e.stopPropagation();
                cancelBlurRef.current = true;
                cancel();
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
          />
        </div>
      ))}
      {missing.length > 0 && (
        <p className="prop-hint" data-testid="attr-values-missing-hint">
          {tr("This copy has no stored value for")} {missing.map((m) => m.tag).join(', ')} {tr("yet (it shows the default). Type a value and press Enter — the field is added to this copy automatically.")}
        </p>
      )}
      {dirtyTags.length > 0 && (
        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginTop: 4 }}>
          <button
            type="button"
            className="mini-btn"
            onMouseDown={(e) => {
              e.preventDefault();
              cancelBlurRef.current = true;
            }}
            onClick={cancel}
          >
            {tr("Cancel")}
          </button>
          <button type="button" className="mini-btn accent" data-testid="attr-values-save" onMouseDown={(e) => e.preventDefault()} onClick={commit}>
            {tr("Save (")}{dirtyTags.length})
          </button>
        </div>
      )}
      {onSyncBlock && outdatedCount > 0 && (
        <button
          type="button"
          className="mini-btn"
          data-testid="attr-sync-block-btn"
          style={{ marginTop: 4 }}
          disabled={disabled}
          onClick={() => onSyncBlock(insert.blockName)}
          title={tr("Give every copy of this block the same fields as the block definition (ATTSYNC)")}
        >
          {outdatedCount === 1 ? 'Sync 1 copy' : `Sync ${outdatedCount} copies`} {tr("of \"")}{insert.blockName}"
        </button>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Block Attributes dialog (ATTDEF / ATTEDIT / ATTSYNC)
// ---------------------------------------------------------------------------

export interface AttributesPanelProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  initialTab?: string;
  onClose: () => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
  onStartCommandState?: (state: ActiveCommandState) => void;
  onOpenSymbolLibrary?: () => void;
  onOpenCreateBlock?: () => void;
}

export const AttributesPanel: React.FC<AttributesPanelProps> = (props) =>
  props.initialTab === 'sync' ? <AttributeSyncPanel {...props} /> : <AttributeEditPanel {...props} />;

const AttributeSyncPanel: React.FC<Pick<AttributesPanelProps, 'doc' | 'onClose' | 'onCommitDoc' | 'onLog'>> = ({
  doc,
  onClose,
  onCommitDoc,
  onLog,
}) => {
  const { tr } = useUiI18n();
  const plan = useMemo(() => planAttributeSync(doc), [doc]);
  const total = plan.reduce((sum, item) => sum + item.outdatedInsertIds.length, 0);

  return (
    <>
      <div className="modal-header">
        <h3>{tr("Sync Fields (ATTSYNC)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <section className="modal-body" aria-label={tr("Out-of-date copies")} data-testid="attsync-section">
        {plan.length === 0 && <p className="prop-hint">{tr("All copies are up to date.")}</p>}
        {plan.map((item) => {
          const count = item.outdatedInsertIds.length;
          return (
            <div key={item.blockName} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <div>
                <strong>{item.blockName}</strong> · {count} {tr("of")} {item.insertCount} {item.insertCount === 1 ? 'copy' : 'copies'} {tr("to update")}
                {item.missingTags.length > 0 && <div>{tr("Add")} {item.missingTags.join(', ')} {tr("with the default value")}</div>}
                {item.obsoleteTags.length > 0 && <div>{tr("Remove")} {item.obsoleteTags.join(', ')}</div>}
              </div>
              {plan.length > 1 && (
                <button type="button" className="mini-btn" aria-label={`Sync ${item.blockName}`} onClick={() => {
                  onCommitDoc((d) => syncBlockAttributes(d, item.blockName), true);
                  onLog([`ATTSYNC: Synced fields on "${item.blockName}".`]);
                }}>
                  {tr("Sync")}
                </button>
              )}
            </div>
          );
        })}
      </section>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{total > 0 ? 'Cancel' : 'Close'}</button>
        {total > 0 && (
          <button type="button" className="btn-primary" data-testid="attsync-all-btn" onClick={() => {
            onCommitDoc((d) => syncAllBlockAttributes(d), true);
            onLog([`ATTSYNC: Synced ${total === 1 ? '1 copy' : `${total} copies`}. (Ctrl+Z undoes it.)`]);
            onClose();
          }}>
            {total === 1 ? 'Sync 1 copy' : `Sync all ${total} copies`}
          </button>
        )}
      </div>
    </>
  );
};

const AttributeEditPanel: React.FC<AttributesPanelProps> = ({
  doc,
  selectedIds,
  initialTab,
  onClose,
  onCommitDoc,
  onLog,
  onStartCommandState,
  onOpenSymbolLibrary,
  onOpenCreateBlock,
}) => {
  const { tr } = useUiI18n();
  // Model Space or the active layout (title blocks usually sit on a layout).
  const spaceEnts = doc.activeSpace === 'model' ? doc.entities : (doc.layouts?.find((l) => l.id === doc.activeSpace)?.paperEntities ?? []);
  const selectedInsert = spaceEnts.find((e): e is InsertEntity => selectedIds.has(e.id) && e.type === 'insert');
  // Named blocks first; an unnamed (*U…) block is listed only when it is the selected copy's block.
  const blockNames = Object.keys(doc.blocks).filter((n) => !n.startsWith('*') || n === selectedInsert?.blockName);
  // '' = "the block I click": nothing selected → the user just clicks the block on the canvas (no dropdown detour).
  const [blkName, setBlkName] = useState(selectedInsert?.blockName ?? '');
  const blk: BlockDefinition | undefined = doc.blocks[blkName];
  const autoHeight = inferBlockAttributeTextHeight(blk, doc.settings.textHeight);
  const [tag, setTag] = useState('');
  const [defVal, setDefVal] = useState('');
  const [prompt, setPrompt] = useState('');
  const [heightRaw, setHeightRaw] = useState('');
  const [align, setAlign] = useState<'left' | 'center' | 'right'>('left');
  const [visible, setVisible] = useState(true);
  const defineRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initialTab === 'define') {
      // Noun-first or verb-first: the cursor is ready in the field name box (saves a click).
      defineRef.current?.scrollIntoView({ block: 'nearest' });
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cleanTag = tag.trim().toUpperCase().replace(/\s+/g, '_');
  const tagExists = Boolean(blk?.attDefs?.some((a) => a.tag === cleanTag));
  const parsedHeight = Number(heightRaw);
  const explicitHeight = Number.isFinite(parsedHeight) && parsedHeight > 0 ? parsedHeight : undefined;
  const heightPlaceholder = blk ? `${Number(autoHeight.toFixed(3))} (block text)` : 'Auto (picked block)';
  // Only copies in the space you are looking at can be clicked (a layout click never reaches Model Space).
  const refInsert = blk
    ? (spaceEnts.find((e): e is InsertEntity => e.type === 'insert' && e.blockName === blkName && selectedIds.has(e.id)) ??
      spaceEnts.find((e): e is InsertEntity => e.type === 'insert' && e.blockName === blkName))
    : undefined;
  const anyCopyPlaced = blkName ? Boolean(refInsert) : spaceEnts.some((e) => e.type === 'insert');
  const canPlace = Boolean(cleanTag) && anyCopyPlaced && Boolean(onStartCommandState);

  const buildDef = (): Omit<BlockAttributeDef, 'position'> => ({
    tag: cleanTag,
    prompt: prompt.trim() || `Enter ${cleanTag}`,
    // Empty default shows "?" on the drawing so an unfilled field is still visible (same as chained fields).
    defaultValue: defVal || '?',
    // 0 = use the text height of whichever block gets clicked.
    height: explicitHeight ?? (blk ? autoHeight : 0),
    ...(align !== 'left' ? { align } : {}),
    ...(!visible ? { invisible: true } : {}),
  });

  const submitOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && canPlace) {
      e.preventDefault();
      placeOnCanvas();
    }
  };

  const placeOnCanvas = () => {
    if (!canPlace || !onStartCommandState) return;
    // Selected copy → place relative to it; otherwise the user clicks ON whichever copy they want (strict pick).
    const anchorId = selectedInsert?.blockName === blkName ? selectedInsert.id : undefined;
    onStartCommandState(createAttDefPlaceState(blkName, buildDef(), anchorId));
    onClose();
  };

  if (blockNames.length === 0) {
    const anonCount = Object.keys(doc.blocks).length;
    return (
      <>
        <div className="modal-header">
          <h3>{tr("Block Attributes (ATTDEF · ATTEDIT)")}</h3>
          <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
        </div>
        <div className="modal-body">
          <p className="prop-hint">
            {anonCount > 0
              ? `This drawing only has ${anonCount} unnamed block(s) (*U…). Select one on the canvas, or give them names with Insert › Name Blocks.`
              : 'No blocks in this drawing yet. Create a block or insert one from the Symbol Library first.'}
          </p>
        </div>
        <div className="modal-footer">
          {onOpenCreateBlock && (
            <button type="button" className="btn-secondary" onClick={() => { onClose(); onOpenCreateBlock(); }}>
              {tr("Create Block →")}
            </button>
          )}
          {onOpenSymbolLibrary ? (
            <button type="button" className="btn-primary" onClick={() => { onClose(); onOpenSymbolLibrary(); }}>
              {tr("Browse Symbol Library →")}
            </button>
          ) : (
            <button type="button" className="btn-primary" onClick={onClose}>{tr("Close")}</button>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="modal-header">
        <h3>{tr("Block Attributes (ATTDEF · ATTEDIT)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body" style={{ display: 'grid', gap: 10 }}>
        <p className="prop-hint" style={{ margin: 0 }}>
          A <strong>{tr("field")}</strong> {tr("(ATTDEF) is a named text slot on the block, shared by every copy, e.g. SEAT with default \"?\". A")} <strong>{tr("value")}</strong> {tr("(ATTEDIT) is what one copy shows in that slot, e.g. table 4 → SEAT = 4. Tip: values can also be typed straight into")} <strong>{tr("Properties")}</strong>.
        </p>

        {/* 1. Values of the selected copy */}
        <section aria-label={tr("Values of the selected copy")}>
          <div className="prop-section-title">{tr("Values on the selected copy (ATTEDIT)")}</div>
          {selectedInsert ? (
            <>
              <p className="prop-hint" style={{ margin: '2px 0 6px' }}>
                {selectedInsert.blockName} {tr("— Enter or Save stores the values as one undo step; Esc cancels.")}
              </p>
              <AttributeValuesEditor
                doc={doc}
                insert={selectedInsert}
                autoFocus={initialTab === 'values'}
                commitOnBlur={false}
                onCommit={(attrs) => {
                  onCommitDoc((d) => updateInsertAttributes(d, selectedInsert.id, attrs), true);
                  onLog([`ATTEDIT: ${Object.entries(attrs).map(([k, v]) => `${k} = "${v}"`).join(', ')} on "${selectedInsert.blockName}".`]);
                  // Opened for editing values (ATTEDIT): close so the updated block is visible right away.
                  if (initialTab === 'values') onClose();
                }}
                onSyncBlock={(name) => {
                  onCommitDoc((d) => syncBlockAttributes(d, name), true);
                  onLog([`ATTSYNC: Synced fields on every "${name}" copy.`]);
                }}
              />
            </>
          ) : (
            <p className="prop-hint" style={{ margin: 0 }}>
              {tr("Select a block on the canvas (or run ATTEDIT and click one) to edit its values.")}
            </p>
          )}
        </section>

        {/* 2. Field definitions */}
        <section aria-label={tr("Fields on the block")} ref={defineRef} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
          <div className="prop-section-title">{tr("Fields on the block (ATTDEF)")}</div>
          <label style={{ display: 'block' }}>
            {tr("Block")}
            <select value={blkName} data-testid="attdef-block" onChange={(e) => setBlkName(e.target.value)}>
              <option value="">{tr("— the block I click on the canvas —")}</option>
              {blockNames.map((n) => {
                const count = doc.blocks[n].attDefs?.length ?? 0;
                return <option key={n} value={n}>{n} ({count} {count === 1 ? 'field' : 'fields'})</option>;
              })}
            </select>
          </label>
          <div style={{ margin: '6px 0' }}>
            {blk && (blk.attDefs ?? []).length === 0 && <p className="prop-hint" style={{ margin: 0 }}>{tr("No fields on this block yet.")}</p>}
            {(blk?.attDefs ?? []).map((ad) => (
              <div key={ad.tag} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span>
                  <code>{ad.tag}</code> {tr("default \"")}{ad.defaultValue}{tr("\" · height")} {Number(ad.height.toFixed(3))}
                  {ad.align && ad.align !== 'left' ? ` · ${ad.align}` : ''}
                  {ad.invisible ? ' · hidden' : ''}
                </span>
                <button
                  type="button"
                  className="mini-btn"
                  style={{ flex: '0 0 auto' }}
                  aria-label={`Remove field ${ad.tag}`}
                  title={`Remove field ${ad.tag} from every "${blkName}" copy`}
                  onClick={() => {
                    onCommitDoc((d) => syncBlockAttributes(removeAttributeDefFromBlock(d, blkName, ad.tag), blkName), true);
                    onLog([`ATTDEF: Removed field "${ad.tag}" from "${blkName}".`]);
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className="grid-2" style={{ gap: 6 }}>
            <label>
              {tr("Field name (tag)")}
              <input data-autofocus={initialTab === 'define' ? 'true' : undefined} type="text" value={tag} placeholder={tr("e.g. REV")} data-testid="attdef-tag" onKeyDown={submitOnEnter} onChange={(e) => setTag(e.target.value.toUpperCase())} />
            </label>
            <label>
              {tr("Default value")}
              <input type="text" value={defVal} placeholder="?" data-testid="attdef-default" onKeyDown={submitOnEnter} onChange={(e) => setDefVal(e.target.value)} />
            </label>
            <label className="span-2">
              {tr("Prompt (question shown when filling in)")}
              <input type="text" value={prompt} placeholder={cleanTag ? `Enter ${cleanTag}` : 'e.g. Revision letter'} onChange={(e) => setPrompt(e.target.value)} />
            </label>
            <label>
              {tr("Text height")}
              <NumberInput min={0} step="any" value={heightRaw} placeholder={heightPlaceholder} onChange={(e) => setHeightRaw(e.target.value)} onDraftChange={(t) => t.trim() === '' && setHeightRaw('')} />
            </label>
            <label>
              {tr("Justify")}
              <select value={align} onChange={(e) => setAlign(e.target.value as 'left' | 'center' | 'right')}>
                <option value="left">{tr("Left")}</option>
                <option value="center">{tr("Center")}</option>
                <option value="right">{tr("Right")}</option>
              </select>
            </label>
            <label className="check-inline span-2">
              <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} />
              {tr("Visible on the drawing (untick for hidden data such as part numbers)")}
            </label>
          </div>
          {tagExists && (
            <p className="prop-hint" style={{ color: 'var(--red)' }}>
              "{cleanTag}{tr("\" already exists on")} {blkName}{tr("; placing it again moves it and updates its settings.")}
            </p>
          )}
          {!blkName && !anyCopyPlaced && (
            <p className="prop-hint" data-testid="attdef-no-copies-hint">
              {tr("No block is placed")} {doc.activeSpace === 'model' ? 'in Model Space' : 'on this layout'} {tr("yet — choose a block in the list above, then use \"Insert a Copy\" to place it.")}
            </p>
          )}
          {!refInsert && blk && (
            <>
              <p className="prop-hint">
                {doc.activeSpace === 'model'
                  ? `"${blkName}" is not placed in the drawing yet — insert a copy first, then add its fields.`
                  : `"${blkName}" is not on this layout — insert a copy (this switches to Model Space), then add its fields there.`}
              </p>
              {onStartCommandState && (
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="attdef-insert-copy-btn"
                  style={{ width: '100%' }}
                  onClick={() => {
                    onStartCommandState(createPlaceBlockCommandState(blkName));
                    onClose();
                  }}
                >
                  {tr("Insert a Copy of")} {blkName} →
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="btn-primary"
            data-testid="attdef-place-btn"
            style={{ width: '100%', marginTop: 6 }}
            disabled={!canPlace}
            onClick={placeOnCanvas}
          >
            {tr("Place Field on Canvas →")}
          </button>
          <p className="prop-hint" style={{ margin: '4px 0 0' }}>
            {tr("The dialog closes; click on")} {blkName ? `a copy of ${blkName}` : 'the block'} {tr("where the field goes (")}{doc.activeSpace === 'model' ? 'with snaps' : 'live preview; snaps work in Model Space only'}{tr("), then type the next field name or press Enter. Every copy of the block gets the field.")}
          </p>
        </section>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Close")}</button>
      </div>
    </>
  );
};

// ---------------------------------------------------------------------------
// Block Editor sections: Dynamic grips + Anonymous block names
// ---------------------------------------------------------------------------

const GRIP_KIND_HELP: Record<DynamicBlockParam['kind'], string> = {
  stretch: 'Stretch: drag to make the block longer/shorter. Everything on the far side of the grip moves.',
  flip: 'Flip: click to mirror the block about its base point.',
  rotate: 'Rotate: drag the grip to turn the copy freely around its base point.',
  visibility: 'Visibility: switch between named looks (states) of the block.',
};

export interface DynamicGripsSectionProps {
  doc: CadDocument;
  blockName: string;
  selectedIds: Set<string>;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
  onStartCommandState?: (state: ActiveCommandState) => void;
  onClose: () => void;
}

export const DynamicGripsSection: React.FC<DynamicGripsSectionProps> = ({
  doc,
  blockName,
  selectedIds,
  onCommitDoc,
  onLog,
  onStartCommandState,
  onClose,
}) => {
  const { tr } = useUiI18n();
  const blk = doc.blocks[blockName];
  const [kind, setKind] = useState<DynamicBlockParam['kind']>('stretch');
  const [axis, setAxis] = useState<'x' | 'y'>('x');
  const [name, setName] = useState('');
  const [linkTag, setLinkTag] = useState('');
  // A field name from another block must never stick when the user switches block.
  useEffect(() => {
    setLinkTag('');
  }, [blockName]);
  if (!blk) return null;
  if (blockName.startsWith('*')) {
    // Unnamed helper blocks from other programs: name first (Name Blocks), then grips work like on any block.
    return (
      <p className="prop-hint" data-testid="dyngrip-anon-hint">
        "{blockName}{tr("\" has no name yet. Give it a name with Insert › Name Blocks first, then add grips.")}
      </p>
    );
  }
  const ref = findReferenceInsert(doc, blockName, selectedIds);
  const params = blk.dynamicParams ?? [];
  const defaultName = kind === 'stretch' ? (axis === 'x' ? 'Width' : 'Depth') : kind === 'flip' ? 'Flip' : kind === 'rotate' ? 'Rotate' : 'Look';
  const selectedCopy = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'insert' && e.blockName === blockName);
  const replacesStretch =
    kind === 'stretch' ? params.find((p) => p.kind === 'stretch' && stretchParamAxis(p, blk.basePoint) === axis) : undefined;

  return (
    <section aria-label={tr("Dynamic grips")} data-testid="dyngrips-section" style={{ display: 'grid', gap: 6 }}>
      <p className="prop-hint" style={{ margin: 0 }}>
        {tr("Grips let every copy of")} <strong>{blockName}</strong> {tr("be resized, mirrored, turned or switched without editing the block.")}
      </p>
      {params.length > 0 && (
        <div>
          {params.map((p) => {
            const link = blk.attrParamLinks?.find((l) => l.paramId === p.id);
            return (
              <div key={p.id} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span>
                  <strong>{p.name}</strong> · {p.kind}
                  {p.kind === 'stretch' ? ` (${stretchParamAxis(p, blk.basePoint) === 'y' ? 'up/down' : 'left/right'})` : ''}
                  {link ? ` · shown in field ${link.tag}` : ''}
                </span>
                <button
                  type="button"
                  className="mini-btn"
                  style={{ flex: '0 0 auto' }}
                  aria-label={`Remove grip ${p.name}`}
                  onClick={() => {
                    onCommitDoc((d) => {
                      const cur = d.blocks[blockName];
                      if (!cur) return d;
                      // Copies stretched by this grip go back to the block's own size (no hidden offsets left behind).
                      const prop =
                        p.kind === 'stretch'
                          ? stretchParamAxis(p, cur.basePoint) === 'y' ? 'stretchY' : 'stretchX'
                          : p.kind === 'rotate'
                            ? 'extraRotation'
                            : p.kind === 'flip'
                              ? p.axis === 'y' ? 'flipY' : 'flipX'
                              : null;
                      const reset = (e: CadEntity): CadEntity => {
                        if (!prop || e.type !== 'insert' || e.blockName !== blockName || !e.dynamicValues?.[prop]) return e;
                        const { [prop]: _drop, ...rest } = e.dynamicValues;
                        return { ...e, dynamicValues: rest };
                      };
                      return {
                        ...d,
                        entities: d.entities.map(reset),
                        layouts: d.layouts?.map((l) => (l.paperEntities ? { ...l, paperEntities: l.paperEntities.map(reset) } : l)),
                        blocks: {
                          ...d.blocks,
                          [blockName]: {
                            ...cur,
                            dynamicParams: (cur.dynamicParams ?? []).filter((x) => x.id !== p.id),
                            attrParamLinks: (cur.attrParamLinks ?? []).filter((l) => l.paramId !== p.id),
                          },
                        },
                      };
                    }, true);
                    onLog([`DYNBLOCKEDITOR: Removed grip "${p.name}" from "${blockName}".`]);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="grid-2" style={{ gap: 6 }}>
        <label>
          {tr("Grip type")}
          <select value={kind} data-testid="dyngrip-kind" onChange={(e) => setKind(e.target.value as DynamicBlockParam['kind'])}>
            <option value="stretch">{tr("Stretch")}</option>
            <option value="flip">{tr("Flip")}</option>
            <option value="rotate">{tr("Rotate")}</option>
          </select>
        </label>
        {kind === 'stretch' || kind === 'flip' ? (
          <label>
            {tr("Direction")}
            <select value={axis} onChange={(e) => setAxis(e.target.value as 'x' | 'y')}>
              <option value="x">{kind === 'flip' ? 'Mirror left ↔ right' : 'Left ↔ right (width)'}</option>
              <option value="y">{kind === 'flip' ? 'Mirror up ↕ down' : 'Up ↕ down (depth)'}</option>
            </select>
          </label>
        ) : (
          <span />
        )}
        <label>
          {tr("Name")}
          <input type="text" value={name} placeholder={defaultName} onChange={(e) => setName(e.target.value)} />
        </label>
        {kind !== 'flip' ? (
          <label title={tr("Optional: keep one of the block's fields equal to this grip's value (e.g. a WIDTH field showing 2000), and change the grip by typing the field value.")}>
            {tr("Show value in field (optional)")}
            <select value={linkTag} onChange={(e) => setLinkTag(e.target.value)}>
              <option value="">{tr("— none —")}</option>
              {(blk.attDefs ?? []).map((a) => (
                <option key={a.tag} value={a.tag}>{a.tag}</option>
              ))}
            </select>
          </label>
        ) : (
          <span />
        )}
      </div>
      <p className="prop-hint" style={{ margin: 0 }}>{GRIP_KIND_HELP[kind]}</p>
      {replacesStretch && (
        <p className="prop-hint" style={{ margin: 0 }} data-testid="dyngrip-replace-hint">
          {tr("A block has one")} {axis === 'y' ? 'up/down' : 'left/right'} {tr("stretch grip — placing this one replaces \"")}{replacesStretch.name}".
        </p>
      )}
      {!ref && (
        <>
          <p className="prop-hint">{tr("Insert a copy of")} {blockName} {tr("first so you can click where the grip goes.")}</p>
          {onStartCommandState && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="dyngrip-insert-copy-btn"
              onClick={() => {
                onStartCommandState(createPlaceBlockCommandState(blockName));
                onClose();
              }}
            >
              {tr("Insert a Copy of")} {blockName} →
            </button>
          )}
        </>
      )}
      <button
        type="button"
        className="btn-primary"
        data-testid="dyngrip-place-btn"
        disabled={!ref || !onStartCommandState}
        onClick={() => {
          if (!ref || !onStartCommandState) return;
          onStartCommandState(
            createDynGripPlaceState(
              blockName,
              selectedCopy?.id,
              {
                name: name.trim() || defaultName,
                kind,
                ...(kind === 'stretch' || kind === 'flip' ? { axis } : {}),
              },
              linkTag || undefined,
            ),
          );
          onClose();
        }}
      >
        {tr("Place Grip on Block →")}
      </button>
      <label className="check-inline">
        <input
          type="checkbox"
          checked={Boolean(blk.autoWipeout)}
          onChange={(e) => {
            const checked = e.target.checked;
            onCommitDoc((d) => {
              const cur = d.blocks[blockName];
              if (!cur) return d;
              return { ...d, blocks: { ...d.blocks, [blockName]: { ...cur, autoWipeout: checked } } };
            }, true);
          }}
        />
        {tr("Hide what lies under the block (auto-wipeout mask)")}
      </label>
    </section>
  );
};

export interface AnonBlocksSectionProps {
  doc: CadDocument;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
  onClose: () => void;
}

/** RENAMEANONBLOCKS with a preview list: the user sees each *U… block and names (or confirms) it. */
export const AnonBlocksSection: React.FC<AnonBlocksSectionProps> = ({ doc, onCommitDoc, onLog, onClose }) => {
  const { tr } = useUiI18n();
  const anon = useMemo(() => {
    // Copies anywhere: Model Space, every layout, and inside other blocks (nested).
    const counts = new Map<string, number>();
    const count = (list: readonly CadEntity[]) => {
      for (const e of list) if (e.type === 'insert' && e.blockName.startsWith('*')) counts.set(e.blockName, (counts.get(e.blockName) ?? 0) + 1);
    };
    count(doc.entities);
    for (const l of doc.layouts ?? []) count(l.paperEntities ?? []);
    for (const b of Object.values(doc.blocks)) count(b.entities);
    return Object.keys(doc.blocks)
      .filter((n) => n.startsWith('*'))
      .map((n) => ({ name: n, copies: counts.get(n) ?? 0 }));
  }, [doc]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [include, setInclude] = useState<Record<string, boolean>>({});
  if (anon.length === 0) {
    return <p className="prop-hint" data-testid="anon-blocks-empty">{tr("No anonymous blocks (*U…) in this drawing.")}</p>;
  }
  const suggestion = (i: number) => `BLOCK_${i + 1}`;
  const chosen = anon.filter((a) => (include[a.name] ?? a.copies > 0));
  const custom: Record<string, string> = {};
  anon.forEach((a, i) => {
    if (chosen.includes(a)) custom[a.name] = (names[a.name] ?? '').trim() || suggestion(i);
  });
  // Exact final names (sanitized, collision suffix like _2) shown BEFORE committing.
  const finalNames = renameAnonymousBlocks(doc, 'BLOCK_', custom).renamedMap;
  return (
    <section aria-label={tr("Anonymous blocks")} data-testid="anon-blocks-section" style={{ display: 'grid', gap: 6 }}>
      <p className="prop-hint" style={{ margin: 0 }}>
        {tr("Other CAD programs create unnamed blocks such as")} <code>*U1</code>{tr(". Give them real names so you can find, edit and reuse them. Blocks with 0 copies (often dimension/hatch helpers) are left alone unless you tick them.")}
      </p>
      {anon.map((a, i) => (
        <div key={a.name} className="layer-card" style={{ display: 'grid', gridTemplateColumns: 'auto 72px 1fr', alignItems: 'center', gap: 8 }}>
          <input
            type="checkbox"
            aria-label={`Rename ${a.name}`}
            checked={include[a.name] ?? a.copies > 0}
            onChange={(e) => setInclude((p) => ({ ...p, [a.name]: e.target.checked }))}
          />
          <SymbolSvgPreview block={doc.blocks[a.name]} height={44} />
          <label style={{ margin: 0 }}>
            <span style={{ fontSize: 11, opacity: 0.8 }}>
              {a.name} · {a.copies} {tr("cop")}{a.copies === 1 ? 'y' : 'ies'} · {doc.blocks[a.name].entities.length} {tr("objects")}
            </span>
            <input
              type="text"
              value={names[a.name] ?? ''}
              placeholder={suggestion(i)}
              data-testid={`anon-name-${i}`}
              onChange={(e) => setNames((p) => ({ ...p, [a.name]: e.target.value.toUpperCase() }))}
            />
            {finalNames[a.name] && finalNames[a.name] !== custom[a.name]?.toUpperCase() && (
              <span className="prop-hint" data-testid={`anon-final-${i}`} style={{ fontSize: 11 }}>
                {tr("→ will be named")} <strong>{finalNames[a.name]}</strong> (name already used)
              </span>
            )}
          </label>
        </div>
      ))}
      <button
        type="button"
        className="btn-primary"
        data-testid="anon-rename-btn"
        disabled={chosen.length === 0}
        onClick={() => {
          onCommitDoc((d) => renameAnonymousBlocks(d, 'BLOCK_', custom).doc, true);
          onLog([
            `RENAMEANONBLOCKS: ${Object.entries(finalNames)
              .map(([from, to]) => `${from} → ${to}`)
              .join(', ')}.`,
          ]);
          onClose();
        }}
      >
        {tr("Rename")} {chosen.length} {tr("Block")}{chosen.length === 1 ? '' : 's'}
      </button>
    </section>
  );
};

// ---------------------------------------------------------------------------
// WBLOCK dialog (no selection): block / objects / whole drawing, base point, file name
// ---------------------------------------------------------------------------

export interface WBlockPanelProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  onClose: () => void;
  onExport: (req: WBlockRequest) => void;
  onStartCommandState?: (state: ActiveCommandState) => void;
}

export const WBlockPanel: React.FC<WBlockPanelProps> = ({ doc, selectedIds, onClose, onExport, onStartCommandState }) => {
  const { tr } = useUiI18n();
  const blockNames = Object.keys(doc.blocks).filter((n) => !n.startsWith('*'));
  const selCount = doc.entities.filter((e) => selectedIds.has(e.id)).length;
  const [source, setSource] = useState<WBlockRequest['source']>(blockNames.length > 0 ? 'block' : selCount > 0 ? 'selection' : 'drawing');
  const [blockName, setBlockName] = useState(blockNames[0] ?? '');
  const [bx, setBx] = useState('0');
  const [by, setBy] = useState('0');
  const defaultFile = source === 'block' ? blockName : source === 'selection' ? `${doc.name}_part` : doc.name;
  const [fileName, setFileName] = useState('');
  const effectiveFile = (fileName.trim() || defaultFile || 'WBlock').replace(/\.dwg$/i, '').replace(/[<>:"/\\|?*]/g, '_');
  const request = (): WBlockRequest => ({
    source,
    ...(source === 'block' ? { blockName } : {}),
    ...(source === 'selection' ? { entityIds: doc.entities.filter((e) => selectedIds.has(e.id)).map((e) => e.id) } : {}),
    fileName: effectiveFile,
  });
  const canSave = source === 'block' ? Boolean(blockName) : source === 'selection' ? selCount > 0 : true;
  // Verb-first: "Selected objects" with nothing selected → pick them on the canvas, then the base point (no dead end).
  const pickObjectsFirst = source === 'selection' && selCount === 0 && Boolean(onStartCommandState);
  const mouseBase = source !== 'block' && Boolean(onStartCommandState);
  const hiddenCount = source === 'drawing' ? hiddenDwgObjects(doc) : 0;
  const baseX = parseFloat(bx);
  const baseY = parseFloat(by);

  return (
    <>
      <div className="modal-header">
        <h3>{tr("Save as New Drawing File (WBLOCK)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body" style={{ display: 'grid', gap: 8 }}>
        <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'grid', gap: 4 }}>
          <legend className="prop-section-title">{tr("What to save")}</legend>
          <label className="check-inline">
            <input type="radio" name="wblock-src" checked={source === 'block'} disabled={blockNames.length === 0} onChange={() => setSource('block')} />
            {tr("A block")}
            <select value={blockName} disabled={source !== 'block'} onChange={(e) => setBlockName(e.target.value)} style={{ marginLeft: 6 }}>
              {blockNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="check-inline">
            <input type="radio" name="wblock-src" data-testid="wblock-src-selection" checked={source === 'selection'} disabled={selCount === 0 && !onStartCommandState} onChange={() => setSource('selection')} />
            {selCount > 0 ? `Selected objects (${selCount})` : 'Objects I pick on the canvas'}
          </label>
          <label className="check-inline">
            <input type="radio" name="wblock-src" checked={source === 'drawing'} onChange={() => setSource('drawing')} />
            {tr("The whole drawing")}
          </label>
        </fieldset>
        {pickObjectsFirst ? (
          <p className="prop-hint" style={{ margin: 0 }}>{tr("Click the objects on the canvas, press Enter, then click the base point (it becomes 0,0 in the new file).")}</p>
        ) : mouseBase ? (
          <p className="prop-hint" style={{ margin: 0 }}>{tr("Pick the base point on the canvas. Press Enter there to keep 0,0.")}</p>
        ) : source !== 'block' ? (
          <div className="grid-2" style={{ gap: 6 }}>
            <p className="prop-hint span-2" style={{ margin: 0 }}>
              {tr("The base point becomes 0,0 in the new file.")}
            </p>
            <label>{tr("Base point X")}<NumberInput step="any" value={bx} onChange={(e) => setBx(e.target.value)} onDraftChange={(t) => t.trim() === '' && setBx('')} /></label>
            <label>{tr("Base point Y")}<NumberInput step="any" value={by} onChange={(e) => setBy(e.target.value)} onDraftChange={(t) => t.trim() === '' && setBy('')} /></label>
          </div>
        ) : (
          <p className="prop-hint" style={{ margin: 0 }}>{tr("The block's base point becomes 0,0. The drawing shows its geometry and field names, and the named definition keeps its fields and grips.")}</p>
        )}
        <label>
          {tr("File name")}
          <input type="text" value={fileName} placeholder={defaultFile} data-testid="wblock-filename" onChange={(e) => setFileName(e.target.value)} />
        </label>
        <p className="prop-hint" style={{ margin: 0 }}>
          {tr("Will be saved as")} <strong>{effectiveFile}.dwg</strong> {tr("in DWG R2000 format.")}
        </p>
        {hiddenCount > 0 && (
          <div role="note" className="file-action-notice warning">
            {`${hiddenCount} ${tr(hiddenCount === 1 ? 'hidden object in Model Space. You will choose whether to show all or export visible only before saving DWG.' : 'hidden objects in Model Space. You will choose whether to show all or export visible only before saving DWG.')}`}
          </div>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
        {pickObjectsFirst && onStartCommandState && (
          <button
            type="button"
            className="btn-primary"
            data-testid="wblock-pick-objects-btn"
            onClick={() => {
              onStartCommandState(createWBlockSelectState({ source: 'selection', fileName: effectiveFile }));
              onClose();
            }}
          >
            {tr("Select Objects on Canvas →")}
          </button>
        )}
        {mouseBase && !pickObjectsFirst && onStartCommandState && (
          <button
            type="button"
            className="btn-primary"
            disabled={!canSave}
            data-testid="wblock-pick-base-btn"
            onClick={() => {
              const req = request();
              onStartCommandState(createWBlockBasePointState(req, source === 'selection' ? selCount : doc.entities.length));
              onClose();
            }}
          >
            {tr("Pick Base Point & Save →")}
          </button>
        )}
        {!pickObjectsFirst && <button
          type="button"
          className={mouseBase ? 'btn-secondary' : 'btn-primary'}
          data-testid="wblock-save-btn"
          disabled={!canSave}
          onClick={() => {
            onExport({
              ...request(),
              ...(source !== 'block' ? { basePoint: { x: Number.isFinite(baseX) ? baseX : 0, y: Number.isFinite(baseY) ? baseY : 0 } } : {}),
            });
            onClose();
          }}
        >
          {mouseBase ? 'Save at 0,0' : `Save ${effectiveFile}.dwg`}
        </button>}
      </div>
    </>
  );
};
