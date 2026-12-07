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
  const rows = useMemo(() => getInsertAttributeRows(insert, doc), [insert, doc]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const cancelBlurRef = useRef(false);
  const firstInputRef = useRef<HTMLInputElement>(null);

  // A different copy (or an external change) resets unsaved drafts.
  useEffect(() => {
    setDrafts({});
  }, [insert.id]);

  const outdatedCount = useMemo(() => {
    if (!onSyncBlock) return 0;
    const plan = planAttributeSync(doc, [insert.blockName]);
    return plan[0]?.outdatedInsertIds.length ?? 0;
  }, [doc, insert.blockName, onSyncBlock]);

  if (rows.length === 0) {
    return (
      <p className="prop-hint" data-testid="attr-values-empty">
        Block "{insert.blockName}" has no fields yet. Add one with <strong>Place Field on Canvas</strong> (Insert › Add Field).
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
          <label htmlFor={`attv-${insert.id}-${r.tag}`} title={r.prompt || r.tag}>
            {r.tag}
            {r.invisible ? ' (hidden)' : ''}
          </label>
          <input
            id={`attv-${insert.id}-${r.tag}`}
            ref={idx === 0 ? firstInputRef : undefined}
            // The dialog focuses this on open and selects it, so typing "4" replaces the "?" default directly.
            data-autofocus={idx === 0 && autoFocus ? 'select' : undefined}
            type="text"
            disabled={disabled}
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
          This copy has no stored value for {missing.map((m) => m.tag).join(', ')} yet (it shows the default). Type a value and
          press Enter — the field is added to this copy automatically.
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
            Cancel
          </button>
          <button type="button" className="mini-btn accent" data-testid="attr-values-save" onMouseDown={(e) => e.preventDefault()} onClick={commit}>
            Save ({dirtyTags.length})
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
          title="Give every copy of this block the same fields as the block definition (ATTSYNC)"
        >
          Sync fields on all {outdatedCount} out-of-date "{insert.blockName}" cop{outdatedCount === 1 ? 'y' : 'ies'}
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

export const AttributesPanel: React.FC<AttributesPanelProps> = ({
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
  const syncPlan = useMemo(() => planAttributeSync(doc), [doc]);
  const outdatedTotal = syncPlan.reduce((s, p) => s + p.outdatedInsertIds.length, 0);
  const syncRef = useRef<HTMLDivElement>(null);
  const defineRef = useRef<HTMLDivElement>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (initialTab === 'sync') syncRef.current?.scrollIntoView({ block: 'nearest' });
    if (initialTab === 'define') {
      // Noun-first or verb-first: the cursor is ready in the field name box (saves a click).
      defineRef.current?.scrollIntoView({ block: 'nearest' });
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cleanTag = tag.trim().toUpperCase().replace(/\s+/g, '_');
  const tagExists = Boolean(blk?.attDefs?.some((a) => a.tag === cleanTag));
  const parsedHeight = parseFloat(heightRaw);
  const height = Number.isFinite(parsedHeight) && parsedHeight > 0 ? parsedHeight : autoHeight;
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
    height: blkName || Number.isFinite(parsedHeight) ? height : 0,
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
          <h3>Block Attributes (ATTDEF · ATTEDIT · ATTSYNC)</h3>
          <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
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
              Create Block →
            </button>
          )}
          {onOpenSymbolLibrary ? (
            <button type="button" className="btn-primary" onClick={() => { onClose(); onOpenSymbolLibrary(); }}>
              Browse Symbol Library →
            </button>
          ) : (
            <button type="button" className="btn-primary" onClick={onClose}>Close</button>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="modal-header">
        <h3>Block Attributes (ATTDEF · ATTEDIT · ATTSYNC)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body" style={{ display: 'grid', gap: 10 }}>
        <p className="prop-hint" style={{ margin: 0 }}>
          A <strong>field</strong> (ATTDEF) is a named text slot on the block, shared by every copy, e.g. SEAT with default "?".
          A <strong>value</strong> (ATTEDIT) is what one copy shows in that slot, e.g. table 4 → SEAT = 4. Tip: values can also be
          typed straight into <strong>Properties</strong>.
        </p>

        {/* 1. Values of the selected copy */}
        <section aria-label="Values of the selected copy">
          <div className="prop-section-title">Values on the selected copy (ATTEDIT)</div>
          {selectedInsert ? (
            <>
              <p className="prop-hint" style={{ margin: '2px 0 6px' }}>
                {selectedInsert.blockName} — Enter or Save stores the values as one undo step; Esc cancels.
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
              Select a block on the canvas (or run ATTEDIT and click one) to edit its values.
            </p>
          )}
        </section>

        {/* 2. Field definitions */}
        <section aria-label="Fields on the block" ref={defineRef} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
          <div className="prop-section-title">Fields on the block (ATTDEF)</div>
          <label style={{ display: 'block' }}>
            Block
            <select value={blkName} data-testid="attdef-block" onChange={(e) => setBlkName(e.target.value)}>
              <option value="">— the block I click on the canvas —</option>
              {blockNames.map((n) => (
                <option key={n} value={n}>
                  {n} ({doc.blocks[n].attDefs?.length ?? 0} fields)
                </option>
              ))}
            </select>
          </label>
          <div style={{ margin: '6px 0' }}>
            {blk && (blk.attDefs ?? []).length === 0 && <p className="prop-hint" style={{ margin: 0 }}>No fields on this block yet.</p>}
            {(blk?.attDefs ?? []).map((ad) => (
              <div key={ad.tag} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span>
                  <code>{ad.tag}</code> default "{ad.defaultValue}" · height {Number(ad.height.toFixed(3))}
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
              Field name (tag)
              <input ref={tagInputRef} data-autofocus={initialTab === 'define' ? 'true' : undefined} type="text" value={tag} placeholder="e.g. REV" data-testid="attdef-tag" onKeyDown={submitOnEnter} onChange={(e) => setTag(e.target.value.toUpperCase())} />
            </label>
            <label>
              Default value
              <input type="text" value={defVal} placeholder="?" data-testid="attdef-default" onKeyDown={submitOnEnter} onChange={(e) => setDefVal(e.target.value)} />
            </label>
            <label className="span-2">
              Prompt (question shown when filling in)
              <input type="text" value={prompt} placeholder={cleanTag ? `Enter ${cleanTag}` : 'e.g. Revision letter'} onChange={(e) => setPrompt(e.target.value)} />
            </label>
            <label>
              Text height
              <input type="number" min={0} step="any" value={heightRaw} placeholder={`${Number(autoHeight.toFixed(3))} (block text)`} onChange={(e) => setHeightRaw(e.target.value)} />
            </label>
            <label>
              Justify
              <select value={align} onChange={(e) => setAlign(e.target.value as 'left' | 'center' | 'right')}>
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </label>
            <label className="check-inline span-2">
              <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} />
              Visible on the drawing (untick for hidden data such as part numbers)
            </label>
          </div>
          {tagExists && (
            <p className="prop-hint" style={{ color: 'var(--red)' }}>
              "{cleanTag}" already exists on {blkName}; placing it again moves it and updates its settings.
            </p>
          )}
          {!blkName && !anyCopyPlaced && (
            <p className="prop-hint" data-testid="attdef-no-copies-hint">
              No block is placed {doc.activeSpace === 'model' ? 'in Model Space' : 'on this layout'} yet — choose a block in the list above, then
              use "Insert a Copy" to place it.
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
                  Insert a Copy of {blkName} →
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
            Place Field on Canvas →
          </button>
          <p className="prop-hint" style={{ margin: '4px 0 0' }}>
            The dialog closes; click on {blkName ? `a copy of ${blkName}` : 'the block'} where the field goes (with snaps), then type the next
            field name or press Enter. Every copy of the block gets the field.
          </p>
        </section>

        {/* 3. ATTSYNC */}
        <section aria-label="Out-of-date copies" ref={syncRef} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }} data-testid="attsync-section">
          <div className="prop-section-title">Copies with missing or old fields (ATTSYNC)</div>
          {syncPlan.length === 0 ? (
            <p className="prop-hint" style={{ margin: 0 }}>All copies have exactly the fields of their block. ✓</p>
          ) : (
            <>
              {syncPlan.map((p) => (
                <div key={p.blockName} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <span>
                    <strong>{p.blockName}</strong>: {p.outdatedInsertIds.length} of {p.insertCount} cop{p.insertCount === 1 ? 'y' : 'ies'}
                    {p.missingTags.length > 0 ? ` lack ${p.missingTags.join(', ')} (gets the default)` : ''}
                    {p.obsoleteTags.length > 0 ? `${p.missingTags.length > 0 ? ';' : ''} still carry removed ${p.obsoleteTags.join(', ')} (removed)` : ''}
                  </span>
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ flex: '0 0 auto' }}
                    onClick={() => {
                      onCommitDoc((d) => syncBlockAttributes(d, p.blockName), true);
                      onLog([`ATTSYNC: Synced ${p.outdatedInsertIds.length} "${p.blockName}" cop${p.outdatedInsertIds.length === 1 ? 'y' : 'ies'}.`]);
                      if (syncPlan.length === 1) onClose(); // that was the last out-of-date block
                    }}
                  >
                    Sync
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="btn-secondary"
                data-testid="attsync-all-btn"
                style={{ width: '100%' }}
                onClick={() => {
                  onCommitDoc((d) => syncAllBlockAttributes(d), true);
                  onLog([`ATTSYNC: Synced ${outdatedTotal} cop${outdatedTotal === 1 ? 'y' : 'ies'} across ${syncPlan.length} block(s). (Ctrl+Z undoes it.)`]);
                  // Everything is in sync now: close so the updated copies are visible.
                  onClose();
                }}
              >
                Sync All ({outdatedTotal} cop{outdatedTotal === 1 ? 'y' : 'ies'})
              </button>
            </>
          )}
        </section>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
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
        "{blockName}" has no name yet. Give it a name with Insert › Name Blocks first, then add grips.
      </p>
    );
  }
  const ref = findReferenceInsert(doc, blockName, selectedIds);
  const params = blk.dynamicParams ?? [];
  const defaultName = kind === 'stretch' ? (axis === 'x' ? 'Width' : 'Depth') : kind === 'flip' ? 'Flip' : kind === 'rotate' ? 'Rotate' : 'Look';
  const selectedCopy = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'insert' && e.blockName === blockName);
  const replacesStretch =
    kind === 'stretch' ? params.find((p) => p.kind === 'stretch' && (p.axis ?? 'x') === axis) : undefined;

  return (
    <section aria-label="Dynamic grips" data-testid="dyngrips-section" style={{ display: 'grid', gap: 6 }}>
      <p className="prop-hint" style={{ margin: 0 }}>
        Grips let every copy of <strong>{blockName}</strong> be resized, mirrored, turned or switched without editing the block.
      </p>
      {params.length > 0 && (
        <div>
          {params.map((p) => {
            const link = blk.attrParamLinks?.find((l) => l.paramId === p.id);
            return (
              <div key={p.id} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span>
                  <strong>{p.name}</strong> · {p.kind}
                  {p.kind === 'stretch' ? ` (${p.axis === 'y' ? 'up/down' : 'left/right'})` : ''}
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
                          ? p.axis === 'y' ? 'stretchY' : 'stretchX'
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
          Grip type
          <select value={kind} data-testid="dyngrip-kind" onChange={(e) => setKind(e.target.value as DynamicBlockParam['kind'])}>
            <option value="stretch">Stretch</option>
            <option value="flip">Flip</option>
            <option value="rotate">Rotate</option>
          </select>
        </label>
        {kind === 'stretch' || kind === 'flip' ? (
          <label>
            Direction
            <select value={axis} onChange={(e) => setAxis(e.target.value as 'x' | 'y')}>
              <option value="x">{kind === 'flip' ? 'Mirror left ↔ right' : 'Left ↔ right (width)'}</option>
              <option value="y">{kind === 'flip' ? 'Mirror up ↕ down' : 'Up ↕ down (depth)'}</option>
            </select>
          </label>
        ) : (
          <span />
        )}
        <label>
          Name
          <input type="text" value={name} placeholder={defaultName} onChange={(e) => setName(e.target.value)} />
        </label>
        {kind !== 'flip' ? (
          <label title="Optional: keep one of the block's fields equal to this grip's value (e.g. a WIDTH field showing 2000), and change the grip by typing the field value.">
            Show value in field (optional)
            <select value={linkTag} onChange={(e) => setLinkTag(e.target.value)}>
              <option value="">— none —</option>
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
          A block has one {axis === 'y' ? 'up/down' : 'left/right'} stretch grip — placing this one replaces "{replacesStretch.name}".
        </p>
      )}
      {!ref && (
        <>
          <p className="prop-hint">Insert a copy of {blockName} first so you can click where the grip goes.</p>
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
              Insert a Copy of {blockName} →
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
        Place Grip on Block →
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
        Hide what lies under the block (auto-wipeout mask)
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
    return <p className="prop-hint" data-testid="anon-blocks-empty">No anonymous blocks (*U…) in this drawing.</p>;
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
    <section aria-label="Anonymous blocks" data-testid="anon-blocks-section" style={{ display: 'grid', gap: 6 }}>
      <p className="prop-hint" style={{ margin: 0 }}>
        Other CAD programs create unnamed blocks such as <code>*U1</code>. Give them real names so you can find, edit and reuse them.
        Blocks with 0 copies (often dimension/hatch helpers) are left alone unless you tick them.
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
              {a.name} · {a.copies} cop{a.copies === 1 ? 'y' : 'ies'} · {doc.blocks[a.name].entities.length} objects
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
                → will be named <strong>{finalNames[a.name]}</strong> (name already used)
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
        Rename {chosen.length} Block{chosen.length === 1 ? '' : 's'}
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
  const baseX = parseFloat(bx);
  const baseY = parseFloat(by);

  return (
    <>
      <div className="modal-header">
        <h3>Save as New Drawing File (WBLOCK)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body" style={{ display: 'grid', gap: 8 }}>
        <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'grid', gap: 4 }}>
          <legend className="prop-section-title">What to save</legend>
          <label className="check-inline">
            <input type="radio" name="wblock-src" checked={source === 'block'} disabled={blockNames.length === 0} onChange={() => setSource('block')} />
            A block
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
            The whole drawing
          </label>
        </fieldset>
        {pickObjectsFirst ? (
          <p className="prop-hint" style={{ margin: 0 }}>Click the objects on the canvas, press Enter, then click the base point (it becomes 0,0 in the new file).</p>
        ) : source !== 'block' ? (
          <div className="grid-2" style={{ gap: 6 }}>
            <p className="prop-hint span-2" style={{ margin: 0 }}>
              {mouseBase ? 'Click the base point on the canvas, or type it here.' : 'Base point:'} It becomes 0,0 in the new file.
            </p>
            <label>Base point X<input type="number" step="any" value={bx} onChange={(e) => setBx(e.target.value)} /></label>
            <label>Base point Y<input type="number" step="any" value={by} onChange={(e) => setBy(e.target.value)} /></label>
          </div>
        ) : (
          <p className="prop-hint" style={{ margin: 0 }}>The block's own base point becomes 0,0 in the new file. Its fields and grips are kept.</p>
        )}
        <label>
          File name
          <input type="text" value={fileName} placeholder={defaultFile} data-testid="wblock-filename" onChange={(e) => setFileName(e.target.value)} />
        </label>
        <p className="prop-hint" style={{ margin: 0 }}>
          Saved as <strong>{effectiveFile}.dwg</strong> (DWG R2000 format — opens in Desk2D and other DWG-capable CAD programs) to your Downloads folder.
        </p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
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
            Select Objects on Canvas →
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
            Pick Base Point & Save →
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
          {mouseBase ? `Save with typed base point` : `Save ${effectiveFile}.dwg`}
        </button>}
      </div>
    </>
  );
};
