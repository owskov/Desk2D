import { referencedDimStyle } from '@core/dimensionStyleRef';
import { currentInputUnits, isImperialUnits } from '@core/coords';
import { formatNumberForInput } from './numberInputModel';
import { overridesForDimStyle, chooseLinearFormat, followLinearFormat, fractional, hasLinearOverride } from '@core/dimensionUnits';
import { DimensionZeros, formatOptions, fractionOptions } from './DimensionFormat';
import { SheetViewContext, ViewControls } from './SheetViewport';
import { acceptsPaperHeight, mainViewRatio, setPaperHeight, validPaperHeight } from '@core/paperHeight';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { siteBlockLabel } from '@core/siteSymbols';
import { flushSync } from 'react-dom';
import { HatchGallery, usePatternLabel } from './HatchGallery';
import { getActiveAnnotationScale } from '@core/annotationOps';
import {
  hatchDrawingToPaper, hatchFieldNumber, hatchPaperScales, hatchPaperToDrawing, hatchPaperUnit,
  hatchPatternSize, hatchScaleForSize, hatchSizeForScale, materialLimited, materialUnitScale, placedHatch,
} from '@core/hatchSize';
import { isMaterial, DEG2RAD, HATCH_PATTERNS, HatchPatternName, RAD2DEG } from '@geom/index';
import {
  ALL_LINETYPES,
  applyInsertAttributeValues,
  bomToCsv,
  boundPartsList,
  localeCsvSeparator,
  getInsertAttributeRows,
  syncBlockAttrParamLinks,
  syncBlockAttributes,
  syncInsertAttributes,
  AppLanguage,
  BlockAttributeDef,
  CAD_SWATCH_PALETTE,
  CadDocument,
  CadEntity,
  clipImageEntity,
  clipXrefEntity,
  cloneEntity,
  computeDimensionGeometry,
  CUSTOM_PROPERTY_MAX_COUNT,
  CUSTOM_PROPERTY_MAX_KEY_LEN,
  CUSTOM_PROPERTY_MAX_VALUE_LEN,
  downloadBlob,
  editLiveWorksheetCell,
  entityClipIsOff,
  entityHasClip,
  followInsertPlacement,
  GDT_SYMBOL_CHAR,
  GdtSymbol,
  InsertEntity,
  getEntityById,
  getEntityMetrics,
  getLayer,
  isIsoLinkMember,
  isoLinkOfEntity,
  ISOLINK_MODE_LABEL,
  isEntityLocked,
  LinetypeName,
  PROPERTIES_TABLE_ROWS,
  resizeTableForTextHeight,
  sanitizeCustomProperties,
  setImageClipOff,
  setXrefClipOff,
  lineweightChoices,
  normalizeHyperlinkUrl,
  resolveDimStyle,
  setDimPropertyOverride,
  dimSuffix,
  editDimTolerance,
  hasMeasuredValue,
  type DimToleranceField,
  type DimStyle,
  type DimensionEntity,
  setDimScaleOverride,
  stretchParamAxis,
  tableColLetters,
  type DoubleClickEdit,
} from '@core/index';
import {
  evaluateFieldText,
  diagnoseTableFormulas,
  evaluateTableFormulas,
  exportTableToCsv,
  formatTableFormulaDiagnostic,
  tableCellRefKey,
  tableDefaultDecimalSeparator,
  type TableFormulaCellDiagnostic,
} from '@scripting/index';
import { commandOptionLabel } from '@core/commandDisplay';
import { isCamPartCandidate, isContourInsideAnother } from '@cam/index';
import { cutListCsvFileName, cutListTableToExcelCsv, excelCsvFormatFor, otherExcelCsvFormat, isOpeningBlockInsert, selectedWireConnection, selectedWireNumbers, setInsertFlip } from '@niche/index';
import { AttributeValuesEditor } from './BlockXrefPanels';
import { useUiI18n } from './UiLanguageContext';
import { GroupProperties } from './GroupProperties';
import { linetypeOptionText, OWN_LINETYPE_VALUE } from './LinetypePicker';
import { linetypeOwnName } from '@core/linetypeChoice';
import { architecturalReading, dimensionTextMovable } from '@core/entityOps';
import { withInsertClip, withInsertClipOff } from '@core/blockClip';
import { trFmt, trUi } from '@core/i18n';
import { closeFromProperties, planPolylineClose } from './polylineClose';
import { formatImageLength, imageHeightForWidth, isImageStretched } from '@core/imageSize';
import { useImagePixelSize } from './useImagePixelSize';
import { spaceEntities } from '@core/spaceEntities';
import { dockCloseTitle } from './dockCloseTitle';
import { CommitNumberInput } from './NumberInput';
import { entityTypeLabel } from './entityTypeLabel';
import {
  lineEndAtLength,
  applyMultiEdit,
  countReverted,
  NumberRule,
  numberRuleError,
  sharedKindOf,
  sharedValue,
  unchangedNumber,
  VARIES,
} from './propertiesMultiEdit';

/**
 * Commit numeric property edits on blur / Enter / arrow step so typing "125" creates 1 undo entry, not 3!
 * "12,5" and "12.5" give 12.5 in every UI language; Escape and an empty or unfinished field keep the stored value.
 */
const isDrawingLength = (label: string) =>
  /^(?:(?:Start|End|Center|Pos|Radius) [XY]|Radius|Diameter|(?:Inner|Outer) R|(?:Global |Wall )?Width|(?:Text )?Height|Offset|Size in the drawing|Length)$/.test(label);

const DraftNumberInput: React.FC<{
  /** null: the selected objects hold different values (the field is empty and shows `placeholder`). */
  value: number | null;
  step: number;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  /** Degrees (Rotation °, Start Deg, Grain (°)): 45-1/2 is never read as a fraction there. */
  angle?: boolean;
  drawingLength?: boolean;
  refuseUnitMarks?: boolean;
  onCommit: (v: number) => void;
  onFocus?: () => void;
  /** A letter was refused, or the field was left holding text that is not a number ("12 mm"); nothing was committed. */
  onNotANumber?: () => void;
  /** The field was emptied and left; nothing was committed. */
  onEmpty?: () => void;
}> = ({ value, step, label, placeholder, disabled, angle, drawingLength, refuseUnitMarks, onCommit, onFocus, onNotANumber, onEmpty }) => (
  <CommitNumberInput
    aria-label={label}
    step={step}
    disabled={disabled}
    placeholder={placeholder}
    angle={angle}
    drawingLength={drawingLength}
    refuseUnitMarks={refuseUnitMarks}
    onFocus={onFocus}
    onRejectedInput={onNotANumber}
    value={value === null || (drawingLength && isImperialUnits(currentInputUnits())) ? value : Number(value.toFixed(4))}
    cancelOnEscape
    onCommit={(v) => {
      if (v === null) onEmpty?.();
      else if (value === null || Math.abs(v - value) > 1e-9) onCommit(v);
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
  ariaInvalid?: boolean;
  className?: string;
  testId?: string;
  disabled?: boolean;
  style?: React.CSSProperties;
  onFocus?: () => void;
  onDraftChange?: (v: string | null) => void;
}> = ({
  value,
  onCommit,
  rows,
  multiline,
  editField,
  id,
  title,
  placeholder,
  ariaLabel,
  ariaInvalid,
  className,
  testId,
  disabled,
  style,
  onFocus,
  onDraftChange,
}) => {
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
  const flushNow = () => flushSync(() => { flush(); setDraft(null); onDraftChange?.(null); });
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
    style,
    className,
    'data-testid': testId,
    'aria-label': ariaLabel,
    'aria-invalid': ariaInvalid,
    'data-dblclick-field': editField,
    value: draft ?? value,
    onFocus: () => {
      cancelRef.current = false;
      onFocus?.();
    },
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      live.current.draft = e.target.value;
      setDraft(e.target.value);
      onDraftChange?.(e.target.value);
    },
    onBlur: () => {
      flush();
      cancelRef.current = false;
      setDraft(null);
      onDraftChange?.(null);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // Ctrl+S saves the drawing with the typed text in it; the field keeps the cursor.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        flushNow();
      } else if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        const cli = document.querySelector<HTMLElement>('[data-testid="cli-input"]');
        if (cli) cli.focus({ preventScroll: true });
        else e.currentTarget.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelRef.current = true;
        const cli = document.querySelector<HTMLElement>('[data-testid="cli-input"]');
        if (cli) cli.focus({ preventScroll: true });
        else e.currentTarget.blur();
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
  onUpdateEntities: (updater: (e: CadEntity) => CadEntity, undoLabel?: string) => void;
  /**
   * Whole-document change as one undo step (used by ATTSYNC so layout/paper-space copies are synced too, and by
   * shared size fields that also update a size rule). `onOutcome` reports whether the change was kept.
   */
  onUpdateDoc?: (
    patch: (d: CadDocument) => CadDocument,
    opts?: { undoLabel?: string; onOutcome?: (applied: boolean, rejected?: boolean, finalDoc?: CadDocument) => void },
  ) => void;
  /** Open Block Attributes › add field for the selected copy (block without any field yet). */
  onAddBlockField?: () => void;
  onUpdateCustomProperties?: (next: Record<string, string>) => void;
  onSelectIds: (ids: Set<string>) => void;
  onJoinMore?: (id: string) => void;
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
  /** Run one of the link actions (ISOLINK keyword) of the selected linked iso view. */
  onIsoLinkAction?: (linkId: string, keyword: string) => void;
  /** Currently focused table cell (synced with the on-canvas error callout). */
  activeTableCell?: { entityId: string; row: number; col: number } | null;
  onActiveTableCellChange?: (cell: { entityId: string; row: number; col: number } | null) => void;
}

/** Move a picture by dx,dy with its clip (Properties Pos X / Pos Y, billede-placering-01). */
function moveImageCorner(c: { position: { x: number; y: number }; clipPolygon?: { x: number; y: number }[] }, dx: number, dy: number) {
  c.position = { x: c.position.x + dx, y: c.position.y + dy };
  if (c.clipPolygon) c.clipPolygon = c.clipPolygon.map((q) => ({ x: q.x + dx, y: q.y + dy }));
}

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
  onJoinMore,
  onClose,
  dockSide = 'left',
  dockFlyout = false,
  dockControls,
  showCutListMeta = false,
  editFocusRequest = null,
  onIsoLinkAction,
  activeTableCell = null,
  onActiveTableCellChange,
}) => {
  const { tr } = useUiI18n();
  const panelRef = useRef<HTMLElement>(null);
  const handledFocusRef = useRef<number | null>(null);
  const [focusedTableCell, setFocusedTableCell] = useState<{ entityId: string; row: number; col: number } | null>(null);
  const [tableCellDraft, setTableCellDraft] = useState<{ entityId: string; row: number; col: number; value: string } | null>(null);
  // A click on the word next to a checkbox (Closed, Bold, End Caps …) works like a click on the box.
  const checkUid = useId();
  const da = uiLang === 'da';
  // Object type in the user's language ("Kreis", "Block"); types without a translated name keep their DXF name.
  const typeLabel = (t: string) => entityTypeLabel(t, uiLang);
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
  const view = React.useContext(SheetViewContext);
  const single = selected.length === 1 ? selected[0] : null;
  // The selection is (part of) one linked iso view: say so and offer its actions.
  const isoLinkView = useMemo(() => {
    const link = selected.length > 0 ? isoLinkOfEntity(doc, selected[0]) : undefined;
    return link && selected.every((e) => isIsoLinkMember(e, link.id)) ? link : undefined;
  }, [doc, selected]);
  // A dimension attached to a linked iso view measures the drawn (projected) length: say so where it is edited.
  const dimOnIsoView = useMemo(() => {
    // Drawings without linked views (almost all) skip the lookup; the shared id index serves the others.
    if (!single || single.type !== 'dimension' || !doc.isoLinks?.length) return false;
    return [single.assocRef1, single.assocRef2, single.assocRef3].some((r) => {
      const t = r ? getEntityById(doc, r.entityId) : undefined;
      return !!t && isIsoLinkMember(t);
    });
  }, [doc, single]);
  const field = blockEditorFields && single?.type === 'text' ? single.attDef ?? blockEditorFields.get(single.id) : undefined;
  const hasSelectedField = blockEditorFields && selected.some(e => blockEditorFields.has(e.id) || (e.type === 'text' && e.attDef));
  const prec = doc.settings.precision;
  const singleLocked = single ? isEntityLocked(single, doc) : false;
  const [pendingClose, setPendingClose] = useState<CadEntity | null>(null);
  useEffect(() => setPendingClose(null), [single, doc.settings.units]);
  const closePlan = single?.type === 'polyline' && !single.closed && pendingClose === single
    ? planPolylineClose(doc, single) : null;
  const closePolyline = (choice?: 'merge' | 'segment') => {
    if (single?.type !== 'polyline' || single.closed || singleLocked || !onUpdateDoc) return;
    if (!choice && planPolylineClose(doc, single).kind === 'ask') {
      setPendingClose(single);
      return;
    }
    setPendingClose(null);
    onUpdateDoc(d => closeFromProperties(d, single, choice));
  };
  const fixedPolyline = single?.type === 'polyline' && !single.closed &&
    doc.constraints?.some(c => c.kind === 'fix' && c.entityIds.includes(single.id));
  const imagePixels = useImagePixelSize(single?.type === 'image' ? single.dataUrl : null);
  const allLocked = selected.length > 0 && selected.every((e) => isEntityLocked(e, doc));
  const notes = doc.activeSpace === 'model' ? selected.filter(acceptsPaperHeight) : [];
  const inInches = doc.settings.units === 'in' || doc.settings.units === 'ft';
  // An object on a sheet is measured in sheet mm. Inch and foot marks follow the drawing's unit, so 1" would become 1 mm.
  const takesUnitMarks = doc.activeSpace === 'model';
  const measuredIn = takesUnitMarks ? doc.settings.units : 'mm';
  const unitMm = inInches ? 25.4 : 1;
  const paperLabel = tr('Height on paper') + (inInches ? ' (in)' : ' (mm)');
  const paperOn = notes.length > 0 && notes.every(e => validPaperHeight(e.paperHeightMm));
  const paperMixed = !paperOn && notes.some(e => validPaperHeight(e.paperHeightMm));
  const commonHeight = paperOn && notes.every(e => e.paperHeightMm === notes[0].paperHeightMm)
    ? notes[0].paperHeightMm! / unitMm : null;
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
  const colorShown = commonVal((e) => e.color);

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

  const updateSingle = (fn: (copy: CadEntity) => void, undoLabel?: string) => {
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
    }, undoLabel);
  };

  /** Insert X, Y, rotation and scale: imported attribute text keeps its place on the block (#176). */
  const updateInsertPlacement = (fn: (copy: InsertEntity) => void) => updateSingle((c) => {
    if (c.type !== 'insert') return;
    const before = cloneEntity(c);
    fn(c);
    const after = followInsertPlacement(before, c);
    if (after !== c) c.attributeOverrides = after.attributeOverrides;
  });

  // ── Fields shared by every selected object (one object uses the same fields) ─────────────────────────────────
  // Group counts by type when multiple selected
  const typeCounts = new Map<string, number>();
  for (const e of selected) typeCounts.set(e.type, (typeCounts.get(e.type) ?? 0) + 1);
  const sharedKind = sharedKindOf(typeCounts.keys());
  const allText = sharedKind === 'text' && !typeCounts.has('mtext');
  const targetsLocked = allLocked;
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [invalidLength, setInvalidLength] = useState<{ label: string; nonPositive?: boolean } | null>(null);
  const invalidLengthRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (invalidLength) invalidLengthRef.current?.scrollIntoView({ block: 'nearest' });
  }, [invalidLength]);
  // A new selection starts without the last edit's message.
  useEffect(() => { setNotice(null); setInvalidLength(null); }, [selectedIds]);

  // "Filter: CIRCLE (6)" narrows the selection to that type and stays shown (also after an edit) while the selection
  // is exactly what the filter picked; "All" brings the original selection back. A new pick (one object) ends it.
  const [filter, setFilter] = useState<{ type: string; from: ReadonlySet<string>; picked: ReadonlySet<string> } | null>(null);
  const filterShown =
    filter && selected.length === filter.picked.size && selected.every((e) => filter.picked.has(e.id)) ? filter : null;
  // Shared values come from the objects an edit can change: locked ones are skipped, so they must not turn a
  // common value into "Varies".
  const sharedFrom = useMemo(() => {
    const editable = selected.filter((e) => !isEntityLocked(e, doc));
    return editable.length ? editable : selected;
  }, [selected, doc]);

  const plural = (n: number, one: string, many: string, vars: Record<string, string | number> = {}) =>
    trFmt(n === 1 ? one : many, { ...vars, n }, uiLang);

  /** Apply one edit to every selected (unlocked) object as one Undo step, and say what happened. */
  const commitShared = (field: string, patch: (e: CadEntity) => CadEntity, sizeEdit = false, undoLabel?: string) => {
    const ids = new Set(selected.map((e) => e.id));
    const radiusOf = sizeEdit ? (e: CadEntity) => (e.type === 'circle' || e.type === 'arc' ? e.radius : undefined) : undefined;
    const run = (d: CadDocument) => applyMultiEdit(d, ids, patch, { isLocked: (e) => isEntityLocked(e, d), radiusOf });
    const pre = run(doc);
    const many = selected.length > 1;
    const skipped = (res: typeof pre, reverted = 0) => {
      const parts: string[] = [];
      if (res.locked) parts.push(plural(res.locked, '1 object on a locked layer was skipped.', '{n} objects on locked layers were skipped.'));
      if (res.rulesUpdated) parts.push(plural(res.rulesUpdated,
        '1 object has a diameter or radius constraint: the constraint now has the new value.',
        '{n} objects have diameter or radius constraints: the constraints now have the new value.'));
      if (res.driven) parts.push(plural(res.driven,
        '1 object was skipped: its size is set by a variable or formula. Change it under Parameters.',
        '{n} objects were skipped: their size is set by a variable or formula. Change it under Parameters.'));
      if (reverted) parts.push(plural(reverted, '1 object was changed back by a constraint.', '{n} objects were changed back by constraints.'));
      return parts;
    };
    if (!pre.doc) {
      const parts = skipped(pre);
      setNotice(parts.length ? { text: parts.join(' '), error: true } : null);
      return;
    }
    const report = (applied: boolean, rejected?: boolean, finalDoc?: CadDocument) => {
      if (!applied || !finalDoc) {
        setNotice(rejected ? { text: tr('Nothing changed. The reason is in the command line.'), error: true } : null);
        return;
      }
      const reverted = countReverted(finalDoc, pre.changedIds, patch);
      const kept = pre.changed - reverted;
      const parts = skipped(pre, reverted);
      if (kept > 0 && (many || parts.length)) parts.unshift(plural(kept, '{field} set on 1 object.', '{field} set on {n} objects.', { field }));
      setNotice(parts.length ? { text: parts.join(' '), error: pre.locked + pre.driven + pre.rulesUpdated + reverted > 0 } : null);
    };
    if (onUpdateDoc) {
      onUpdateDoc((d) => run(d).doc ?? d, { onOutcome: report, undoLabel });
    } else {
      onUpdateEntities((e) => (pre.changedIds.has(e.id) ? patch(e) : e));
      report(true, false, pre.doc);
    }
  };

  const sharedNum = (
    label: string,
    get: (e: CadEntity) => number,
    set: (e: CadEntity, v: number) => CadEntity,
    rule: NumberRule = 'any',
    step = 1,
    sizeEdit = false,
    unit = '',
  ) => {
    const shown = unit ? `${tr(label)} (${unit})` : tr(label, 'prop');
    const val = sharedValue(sharedFrom, get);
    const varies = val === VARIES;
    return (
      <div className="prop-row" key={label} data-shared-field={label}>
        <label>{shown}</label>
        <DraftNumberInput
          value={varies || val === undefined ? null : val}
          placeholder={varies ? tr('Varies') : undefined}
          step={step}
          label={shown}
          disabled={targetsLocked}
          drawingLength={takesUnitMarks && isDrawingLength(label)} refuseUnitMarks={!takesUnitMarks && isDrawingLength(label)} angle={/°|\bDeg$/.test(label)}
          onFocus={() => setNotice(null)}
          onNotANumber={() => setNotice({ text: trFmt('{field} must be a number.', { field: shown }, uiLang), error: true })}
          onEmpty={() => setNotice({ text: trFmt('{field} was left empty, so nothing changed. Type a number.', { field: shown }, uiLang) })}
          onCommit={(v) => {
            const err = numberRuleError(rule, v);
            if (err) {
              setNotice({ text: trFmt(err, { field: shown }, uiLang), error: true });
              return;
            }
            commitShared(shown, (e) => set(e, v), sizeEdit);
          }}
        />
      </div>
    );
  };

  const sharedSelect = (
    label: string,
    get: (e: CadEntity) => string,
    options: ReadonlyArray<{ value: string; label: string }>,
    set: (e: CadEntity, v: string) => CadEntity,
  ) => {
    const shown = label === 'Dimension format' ? tr('Format for selection') : tr(label);
    const val = sharedValue(sharedFrom, get);
    const varies = val === VARIES;
    const known = varies || options.some((o) => o.value === val);
    return (
      <div className={label === 'Dimension format' ? 'prop-row col' : 'prop-row'} key={label} data-shared-field={label}>
        <label>{shown}</label>
        <select
          aria-label={shown}
          disabled={targetsLocked}
          value={varies ? VARIES : String(val ?? '')}
          onChange={(e) => {
            const v = e.target.value;
            if (v === VARIES) return;
            const undoLabel = label === 'Dimension format' ? `${shown} · ${e.target.selectedOptions[0].text}` : undefined;
            commitShared(shown, (ent) => set(ent, v), false, undoLabel);
          }}
        >
          {varies && <option value={VARIES}>{tr('Varies')}</option>}
          {!known && val !== undefined && <option value={String(val)}>{String(val)}</option>}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
    );
  };

  /** `{...e, key: v}` for the types given, or `e` itself when it already has the value (no change, no Undo step). */
  const numSet = <K extends string>(types: readonly string[], key: K, v: number) => (e: CadEntity): CadEntity => {
    if (!types.includes(e.type)) return e;
    const cur = (e as unknown as Record<K, number | undefined>)[key];
    return cur !== undefined && unchangedNumber(cur, v) ? e : ({ ...e, [key]: v, ...(key === 'height' ? { standardHeight: undefined } : {}) } as CadEntity);
  };
  const ROUND = ['circle', 'arc'] as const;
  const TEXTS = ['text', 'mtext'] as const;
  const radiusField = (e: CadEntity) => (e.type === 'circle' || e.type === 'arc' ? e.radius : 0);
  const roundFields = (withDiameter: boolean) => (
    <>
      {sharedNum('Radius', radiusField, (e, v) => numSet(ROUND, 'radius', v)(e), 'positive', 1, true)}
      {withDiameter && sharedNum('Diameter', (e) => radiusField(e) * 2, (e, v) => numSet(ROUND, 'radius', v / 2)(e), 'positive', 1, true)}
    </>
  );
  const textHeightRotation = () => (
    <>
      {!paperOn && !paperMixed && sharedNum('Height', (e) => (e.type === 'text' || e.type === 'mtext' ? e.height : 0), (e, v) => numSet(TEXTS, 'height', v)(e), 'positive')}
      {sharedNum('Rotation °', (e) => (e.type === 'text' || e.type === 'mtext' ? e.rotation * RAD2DEG : 0),
        (e, v) => (e.type === 'text' || e.type === 'mtext') && !unchangedNumber(e.rotation * RAD2DEG, v) ? { ...e, rotation: v * DEG2RAD } : e)}
    </>
  );
  const textStyleOptions = (doc.textStyles ?? []).map((s) => ({ value: s.name, label: s.name }));
  const defaultTextStyle = doc.textStyles?.[0]?.name ?? 'Standard';
  const applyLeaderTextStyle = (e: CadEntity, v: string): CadEntity => {
    if (e.type !== 'leader' || (e.styleName ?? defaultTextStyle) === v) return e;
    const st = doc.textStyles?.find((s) => s.name.toLowerCase() === v.toLowerCase());
    return {
      ...e,
      styleName: v,
      fontFamily: st?.fontFamily ?? 'sans',
      widthFactor: st?.widthFactor && st.widthFactor > 0 ? st.widthFactor : 1,
      obliqueDeg: st?.obliqueDeg && Math.abs(st.obliqueDeg) > 1e-4 ? st.obliqueDeg : 0,
      bold: Boolean(st?.bold),
      italic: Boolean(st?.italic),
      annotative: st?.annotative ? true : undefined,
    };
  };
  const leaderSharedFields = () => (
    <>
      {sharedNum('Text Height', (e) => (e.type === 'leader' ? e.textHeight : 0), (e, v) => numSet(['leader'], 'textHeight', v)(e), 'positive')}
      {sharedSelect('Text Style', (e) => (e.type === 'leader' ? e.styleName ?? defaultTextStyle : ''), textStyleOptions, applyLeaderTextStyle)}
      {sharedNum('Width Factor', (e) => (e.type === 'leader' ? e.widthFactor ?? 1 : 1),
        (e, v) => e.type === 'leader' && !unchangedNumber(e.widthFactor ?? 1, v) ? { ...e, widthFactor: v } : e, 'positive', 0.1)}
    </>
  );
  const textStyleFields = (withTextOnly: boolean) => (
    <>
      {sharedSelect('Text Style', (e) => (e.type === 'text' || e.type === 'mtext' ? e.styleName ?? defaultTextStyle : ''), textStyleOptions,
        (e, v) => (e.type === 'text' || e.type === 'mtext') && (e.styleName ?? defaultTextStyle) !== v ? { ...e, styleName: v } : e)}
      {withTextOnly && sharedNum('Width Factor', (e) => (e.type === 'text' ? e.widthFactor ?? 1 : 1),
        (e, v) => e.type === 'text' && !unchangedNumber(e.widthFactor ?? 1, v) ? { ...e, widthFactor: v } : e, 'positive', 0.1)}
      {withTextOnly && sharedSelect('Justify', (e) => (e.type === 'text' ? e.align : ''),
        [{ value: 'left', label: tr('Left') }, { value: 'center', label: tr('Center') }, { value: 'right', label: tr('Right') }],
        (e, v) => e.type === 'text' && e.align !== v ? { ...e, align: v as 'left' | 'center' | 'right' } : e)}
    </>
  );
  const dimStyleOptions = (doc.dimStyles?.length ? doc.dimStyles : [doc.dimStyle]).map((s) => ({ value: s.name, label: s.name }));
  const dimOverride = (key: 'textHeight' | 'precision', v: number) => (e: CadEntity): CadEntity =>
    e.type === 'dimension' ? setDimPropertyOverride(e, doc, key, v) : e;
  const toleranceFields = () => {
    const dims = sharedFrom.filter((e): e is DimensionEntity => e.type === 'dimension');
    if (!dims.length || !dims.every(hasMeasuredValue)) return null;
    const styles = dims.map((e) => resolveDimStyle(e, doc));
    const mode = sharedValue(styles, (s) => s.toleranceMode ?? 'none');
    const suffix = sharedValue(styles, dimSuffix);
    const change = <K extends DimToleranceField,>(key: K, label: string, value: DimStyle[K] | undefined) =>
      commitShared(label, (e) => e.type === 'dimension' ? editDimTolerance(e, doc, key, value) : e);
    const row = (key: DimToleranceField, label: string, control: React.ReactNode) => {
      const reset = tr('Use style value');
      return (
        <div className="prop-row dim-tol-row" data-shared-field={key}>
          <label>{label}</label>
          {control}
          <button type="button" className="mini-btn" title={reset} aria-label={label + ' — ' + reset}
            disabled={targetsLocked || !dims.some((e) =>
              e.styleOverrides?.[key === 'tolerancePrecision' && e.dimType === 'angular' ? 'angularPrecision' : key] !== undefined)}
            onClick={() => change(key, label, undefined)}>↶</button>
        </div>
      );
    };
    const number = (key: 'toleranceUpper' | 'toleranceLower' | 'tolerancePrecision', label: string) => {
      const precision = key === 'tolerancePrecision';
      const value = precision
        ? sharedValue(dims, (e) => {
            const style = resolveDimStyle(e, doc);
            return e.dimType === 'angular' ? style.angularPrecision : style.tolerancePrecision;
          })
        : sharedValue(styles, (s) => key === 'toleranceLower' ? -(s.toleranceLower ?? 0) : s.toleranceUpper ?? 0);
      return row(key, label, <CommitNumberInput
        aria-label={label} step={precision ? 1 : 0.01} cancelOnEscape
        value={typeof value === 'number' ? value : null}
        placeholder={value === VARIES ? tr('Varies') : tr('Auto')}
        onFocus={() => setNotice(null)}
        onRejectedInput={() => setNotice({ text: trFmt('{field} must be a number.', { field: label }, uiLang), error: true })}
        onCommit={(v) => {
          if (v === null) return;
          const err = numberRuleError(precision ? 'precision' : mode === 'symmetrical' ? 'nonNegative' : 'any', v);
          if (err) setNotice({ text: trFmt(err, { field: label }, uiLang), error: true });
          else change(key, label, v);
        }}
      />);
    };
    return (
      <div className="dim-tolerance" data-testid="dim-tolerance" key={dims.map(e => e.id).join(',')}>
        {row('toleranceMode', tr('Tolerance'), (
          <select aria-label={tr('Tolerance')} value={mode} onChange={(e) => {
            const group = e.currentTarget.closest('.dim-tolerance');
            change('toleranceMode', tr('Tolerance'), e.target.value as DimStyle['toleranceMode']);
            requestAnimationFrame(() => group?.scrollIntoView({ block: 'nearest' }));
          }}>
            {mode === VARIES && <option disabled value={VARIES}>{tr('Varies')}</option>}
            <option value="none">{tr('None')}</option>
            <option value="symmetrical">{tr('Symmetrical (±)')}</option>
            <option value="deviation">{tr('Upper and lower')}</option>
            <option value="limits">{tr('Limits (Max / Min)')}</option>
          </select>
        ))}
        {mode !== 'none' && mode !== VARIES && <>
          {number('toleranceUpper', mode === 'symmetrical' ? '±' : tr('Upper Tol'))}
          {mode !== 'symmetrical' && number('toleranceLower', tr('Lower Tol'))}
          {number('tolerancePrecision', tr('Decimals'))}
        </>}
        {row('dimPost', tr('Fit / suffix'), <DraftTextField
          ariaLabel={tr('Fit / suffix')} value={suffix === VARIES ? '' : suffix ?? ''}
          placeholder={suffix === VARIES ? tr('Varies') : 'H7, g6'}
          onCommit={(v) => change('dimPost', tr('Fit / suffix'), v)}
        />)}
        <div className="prop-hint">↶ {tr('Use style value')}</div>
      </div>
    );
  };
  const linearOnly = sharedFrom.every(e => e.type === 'dimension' && e.dimType !== 'angular');
  const fractionOnly = linearOnly && sharedFrom.every(e => e.type === 'dimension' && fractional(resolveDimStyle(e, doc).unitFormat));
  const showFormatFirst = inInches && single?.type === 'dimension' && linearOnly;
  const dimensionFields = () => (
    <>
      {sharedSelect('Dim Style', (e) => (e.type === 'dimension' ? referencedDimStyle(doc, e.styleName)?.name ?? e.styleName ?? doc.dimStyle.name : ''), dimStyleOptions,
        (e, v) => e.type === 'dimension' && (e.styleName ?? doc.dimStyle.name) !== v
          ? { ...e, styleName: v, styleOverrides: overridesForDimStyle(e, doc, doc.dimStyles?.find(s => s.name === v) ?? doc.dimStyle) }
          : e)}
      {toleranceFields()}
      {sharedNum('Text Height', (e) => (e.type === 'dimension' ? resolveDimStyle(e, doc).textHeight : 0), (e, v) => dimOverride('textHeight', v)(e), 'positive', 0.5)}
      {linearOnly && sharedSelect('Dimension format',
        e => e.type === 'dimension' ? String(resolveDimStyle(e, doc).unitFormat ?? 2) : '', formatOptions(tr, single?.type === 'dimension' ? resolveDimStyle(single, doc).unitFormat : undefined),
        (e, v) => {
          if (e.type !== 'dimension') return e;
          const style = resolveDimStyle(e, doc);
          if ((style.unitFormat ?? 2) === Number(v)) return e;
          return { ...e, styleOverrides: { ...e.styleOverrides, ...chooseLinearFormat(style, doc.settings.units, Number(v), true) } };
        })}
      {linearOnly && single?.type === 'dimension' && hasLinearOverride(single) && (
        <div className="prop-row">
          <strong>{tr('Custom format')}</strong>
          <button type="button" className="btn-secondary" disabled={targetsLocked} data-testid="follow-dim-format"
            onClick={() => commitShared(tr('Dimension format'), e => {
              if (e.type !== 'dimension') return e;
              const base = resolveDimStyle({ ...e, styleOverrides: undefined }, doc);
              return followLinearFormat(e, base, doc.settings.units);
            }, false, tr('Follow style'))}>{tr('Follow style')}</button>
        </div>
      )}
      {linearOnly && single?.type === 'dimension' && (
        <DimensionZeros disabled={targetsLocked} format={resolveDimStyle(single, doc).unitFormat ?? 2} zin={resolveDimStyle(single, doc).zeroSuppression ?? 0}
          changeZero={zeroSuppression => updateSingle(c => {
            if (c.type === 'dimension') c.styleOverrides = { ...c.styleOverrides, zeroSuppression };
          })} />
      )}
      {fractionOnly ? sharedSelect('Precision',
        e => e.type === 'dimension' ? String(resolveDimStyle(e, doc).precision) : '', fractionOptions(single?.type === 'dimension' ? resolveDimStyle(single, doc).precision : 6),
        (e, v) => dimOverride('precision', Number(v))(e)) : sharedNum('Precision', (e) => (e.type === 'dimension' ? resolveDimStyle(e, doc).precision : 0), (e, v) => dimOverride('precision', v)(e), 'precision', 1)}
    </>
  );
  /** Scale and rotation about each copy's own insertion point; imported attribute text keeps its place (#176). */
  const insertSet = (key: 'scaleX' | 'scaleY' | 'rotation', v: number) => (e: CadEntity): CadEntity => {
    if (e.type !== 'insert') return e;
    const value = key === 'rotation' ? v * DEG2RAD : v;
    if (unchangedNumber(key === 'rotation' ? e.rotation * RAD2DEG : e[key], v)) return e;
    return followInsertPlacement(e, { ...e, [key]: value });
  };
  const insertFields = () => (
    <>
      {sharedNum('Scale X', (e) => (e.type === 'insert' ? e.scaleX : 0), (e, v) => insertSet('scaleX', v)(e), 'nonZero', 0.1)}
      {sharedNum('Scale Y', (e) => (e.type === 'insert' ? e.scaleY : 0), (e, v) => insertSet('scaleY', v)(e), 'nonZero', 0.1)}
      {sharedNum('Rotation °', (e) => (e.type === 'insert' ? e.rotation * RAD2DEG : 0), (e, v) => insertSet('rotation', v)(e), 'any', 15)}
    </>
  );
  const polylineWidthField = () =>
    sharedNum('Global Width', (e) => (e.type === 'polyline' ? e.width ?? 0 : 0),
      (e, v) => e.type === 'polyline' && !unchangedNumber(e.width ?? 0, v) ? { ...e, width: v > 0 ? v : undefined } : e, 'nonNegative', 0.5);
  const patternLabel = usePatternLabel();
  const changePattern = (e: CadEntity, v: string): CadEntity =>
    e.type === 'hatch' && (e.pattern !== v || e.customPatternName)
      ? { ...e, pattern: v as HatchPatternName, customPatternName: undefined,
          ...(isMaterial(v) ? placedHatch(v, e.loops, doc.settings.units, materialUnitScale(doc.settings.units), e.angle)
            : v === 'AR-BRICK' ? { scale: 22 * materialUnitScale(doc.settings.units) } : {}) } : e;
  const [paperDenominator, setPaperDenominator] = useState<number>();
  const hatchSizes = () => {
    const first = sharedFrom[0];
    if (first?.type !== 'hatch' || !hatchPatternSize(first.pattern) || doc.settings.unsupportedSourceUnits ||
        !sharedFrom.every(e => e.type === 'hatch' && !e.customPatternName && e.pattern === first.pattern)) return null;
    const units = doc.settings.units;
    const sheet = getActiveAnnotationScale(doc);
    const choices = hatchPaperScales(units, sheet);
    const denom = paperDenominator && choices.includes(paperDenominator) ? paperDenominator : sheet;
    const size = (e: CadEntity) => e.type === 'hatch' ? hatchSizeForScale(e.pattern, e.scale) ?? 0 : 0;
    const setSize = (e: CadEntity, v: number) => {
      if (e.type !== 'hatch') return e;
      const scale = hatchScaleForSize(e.pattern, v);
      return scale ? numSet(['hatch'], 'scale', scale)(e) : e;
    };
    return (
      <>
        {sharedNum('Size in the drawing', e => hatchFieldNumber(size(e)), setSize, 'positive', 0.1, false, units)}
        <div className="prop-row">
          <label>{tr('Sheet scale')}</label>
          <select aria-label={tr('Sheet scale')} data-testid="props-hatch-paper-scale" value={denom}
            disabled={targetsLocked} onChange={e => setPaperDenominator(Number(e.target.value))}>
            {choices.map(n => <option key={n} value={n}>1:{n}</option>)}
          </select>
        </div>
        {sharedNum('Size on paper', e => hatchFieldNumber(hatchDrawingToPaper(size(e), denom, units)),
          (e, v) => setSize(e, hatchPaperToDrawing(v, denom, units)), 'positive', 0.1, false, hatchPaperUnit(units))}
      </>
    );
  };
  const hatchFields = () => (
    <>
      {sharedSelect('Pattern', (e) => (e.type === 'hatch' ? e.pattern : ''), HATCH_PATTERNS.map(p => ({ value: p, label: patternLabel(p) })), changePattern)}
      {hatchSizes()}
      {!targetsLocked && <details open>
        <summary>{tr('Search patterns')}</summary>
        <HatchGallery value={single?.type === 'hatch' ? single.pattern : undefined}
          onChange={p => commitShared(tr('Pattern'), e => changePattern(e, p))} />
      </details>}
      {sharedFrom.some(e => e.type === 'hatch' && materialLimited(e)) &&
        <p role="status">{tr('Too many hatch lines. The pattern was enlarged to cover the area.', 'cmd.history')}</p>}
      {sharedNum('Scale', (e) => (e.type === 'hatch' ? e.scale : 0), (e, v) => numSet(['hatch'], 'scale', v)(e), 'positive', 0.25)}
      {sharedNum('Angle °', (e) => (e.type === 'hatch' ? e.angle : 0), (e, v) => numSet(['hatch'], 'angle', v)(e), 'any', 15)}
    </>
  );
  const sharedNotice = notice && (
    <p className="prop-hint" role="status" data-testid="props-shared-notice" style={notice.error ? { color: 'var(--amber)' } : undefined}>
      {notice.text}
    </p>
  );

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
    const length = isDrawingLength(label);
    return (
      <React.Fragment key={label}>
        <div className="prop-row" title={title}>
          <label>{shown}</label>
          <DraftNumberInput value={val} step={step} label={shown} disabled={singleLocked} drawingLength={takesUnitMarks && length} refuseUnitMarks={!takesUnitMarks && length}
            angle={/°|\bDeg$/.test(label)} onCommit={onChange}
            onFocus={() => setInvalidLength(previous => previous?.label === label ? null : previous)}
            onNotANumber={length ? () => setInvalidLength({ label }) : undefined} />
        </div>
        {invalidLength?.label === label && (
          <p ref={invalidLengthRef} role="alert" className="prop-hint" style={{ color: 'var(--amber)' }}>
            {invalidLength.nonPositive ? tr('Enter a length greater than zero. The value is unchanged.')
              : label === 'Length' ? tr('Cannot read this length. The value is unchanged.')
              : trFmt('{field} needs a valid length. The value is unchanged.', { field: shown }, uiLang)}
            {inInches && takesUnitMarks && !invalidLength.nonPositive && <span style={{ display: 'block' }}>{tr('Examples')} · 16′ · 1′-4 5/16″ · 5/16″</span>}
          </p>
        )}
      </React.Fragment>
    );
  };

  const textGeometryFields = (text: Extract<CadEntity, { type: 'text' | 'mtext' }>, minimumHeight = 0.2) => (
    <>
      {numField('Pos X', text.position.x, (v) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.position.x = v; }))}
      {numField('Pos Y', text.position.y, (v) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.position.y = v; }))}
      {!text.paperHeightMm && numField('Height', text.height, (v) => updateSingle((c) => { if ((c.type === 'text' || c.type === 'mtext') && v > minimumHeight && c.height !== v) { c.height = v; delete c.standardHeight; } }))}
      {numField('Rotation °', text.rotation * RAD2DEG, (v) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.rotation = v * DEG2RAD; }))}
    </>
  );

  const metrics = single ? getEntityMetrics(single, doc) : null;
  const lineInches = inInches && doc.activeSpace === 'model' && single?.type === 'line' && metrics?.length
    ? metrics.length * (doc.settings.units === 'ft' ? 12 : 1) : 0;

  // A double-click on the drawing: the cursor goes into the object's field with its text selected, so typing replaces
  // it. Once per request; the panel may just have opened, so the field is looked for over a few frames.
  useEffect(() => {
    if (activeTableCell && single?.type === 'table' && activeTableCell.entityId === single.id) {
      setFocusedTableCell(activeTableCell);
    }
  }, [activeTableCell, single?.id, single?.type]);

  useEffect(() => {
    const req = editFocusRequest;
    if (!req || handledFocusRef.current === req.nonce || single?.id !== req.id) return undefined;
    if (req.edit.kind === 'cell' && single?.type === 'table') {
      const nextCell = { entityId: single.id, row: req.edit.row, col: req.edit.col };
      setFocusedTableCell(nextCell);
      onActiveTableCellChange?.(nextCell);
    }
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
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } else if (++tries < 6) {
        raf = requestAnimationFrame(put);
      }
    };
    put();
    return () => cancelAnimationFrame(raf);
  }, [editFocusRequest, single?.id, single?.type, onActiveTableCellChange]);

  const singleTable = single?.type === 'table' ? single : null;
  const tableDecimalSep = tableDefaultDecimalSeparator(doc.dimStyle?.decimalSeparator, uiLang);
  const tableDiagnostics = useMemo(() => {
    if (!singleTable) return null;
    if (
      tableCellDraft &&
      tableCellDraft.entityId === singleTable.id &&
      singleTable.rows <= 100
    ) {
      const { row: dr, col: dc, value: dv } = tableCellDraft;
      const nextCells = singleTable.cells.map((r, rIdx) =>
        rIdx === dr ? r.map((cell, cIdx) => (cIdx === dc ? dv : cell)) : r,
      );
      const nextFormulas = { ...(singleTable.formulas ?? {}) };
      const fKey = `${dr},${dc}`;
      const a1Key = tableCellRefKey(dr, dc);
      if (dv.trim().startsWith('=')) {
        nextFormulas[fKey] = dv.trim();
        delete nextFormulas[a1Key];
      } else {
        delete nextFormulas[fKey];
        delete nextFormulas[a1Key];
      }
      return diagnoseTableFormulas({ ...singleTable, cells: nextCells, formulas: nextFormulas }, { decimalSeparator: tableDecimalSep });
    }
    return diagnoseTableFormulas(singleTable, { decimalSeparator: tableDecimalSep });
  }, [singleTable, tableCellDraft, tableDecimalSep]);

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
            title={dockCloseTitle(tr("Properties"), uiLang, tr('Ctrl+1 after editing a field'))}
            aria-label={tr("Close Properties")}
          >
            ✕
          </button>
        </div>
      </div>

      <div className="dock-body">
        {view?.vp ? <ViewControls /> : selected.length === 0 ? (
          <div className="prop-empty">
            <div className="prop-section-title">{tr("Drawing Overview")}</div>
            <div className="prop-kv"><span>{tr("Drawing")}</span><strong>{doc.name}</strong></div>
            <div className="prop-kv"><span>{tr("Entities")}</span><strong>{doc.entities.length}</strong></div>
            <div className="prop-kv"><span>{tr("Layers")}</span><strong>{doc.layers.length}</strong></div>
            <div className="prop-kv"><span>{tr("Blocks")}</span><strong>{Object.keys(doc.blocks).length}</strong></div>
            <div className="prop-kv"><span>{tr("Constraints")}</span><strong>{doc.constraints?.length ?? 0}</strong></div>
            <div className="prop-kv"><span>{tr("Parameters")}</span><strong>{doc.parameters?.length ?? 0}</strong></div>
            <div className="prop-kv"><span>{tr("Units")}</span><strong>{doc.settings.units}</strong></div>
            <div className="prop-kv"><span>{tr("Grid Spacing")}</span><strong>{inInches ? formatNumberForInput(doc.settings.gridSpacing, 8) : doc.settings.gridSpacing}
              {doc.settings.units === 'ft' && doc.activeSpace === 'model' && <small style={{ display: 'block' }}>
                {architecturalReading(doc.settings.gridSpacing * 12, doc.dimStyle)}
              </small>}</strong></div>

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
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        const cli = document.querySelector<HTMLElement>('[data-testid="cli-input"]');
                        if (cli) cli.focus({ preventScroll: true });
                        else e.currentTarget.blur();
                      }
                    }}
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
                        e.preventDefault();
                        tryAddCustomProp();
                        const cli = document.querySelector<HTMLElement>('[data-testid="cli-input"]');
                        if (cli) cli.focus({ preventScroll: true });
                        else e.currentTarget.blur();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        const cli = document.querySelector<HTMLElement>('[data-testid="cli-input"]');
                        if (cli) cli.focus({ preventScroll: true });
                        else e.currentTarget.blur();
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
            {(['defaultValue', 'prompt'] as const).map(key => (
              <label key={key} style={{ display: 'grid', gap: 3, marginBottom: 6 }}>
                {key === 'defaultValue' ? tr("Default value") : tr("Prompt (question shown when filling in)")}
                <DraftTextField id={`bedit-${key}`} value={field[key]} disabled={singleLocked}
                  onCommit={value => updateSingle(c => {
                    if (c.type === 'text') c.attDef = { ...(c.attDef ?? field), [key]: value };
                  })} />
              </label>
            ))}
            {textGeometryFields(single, 0)}
            <p className="prop-hint">
              {tr("Move the field with its canvas grip. Use Edit Values on an inserted block to change its value.")}
            </p>
          </div>
        ) : hasSelectedField ? (
          <p className="prop-hint">
            {tr("Select one field to edit its default value, prompt, position, height and rotation.")}
          </p>
        ) : (
          <>
            <div className="prop-selection-header">
              <strong>
                {isoLinkView
                  ? `${tr("Linked iso view")} (${selected.length})`
                  : single ? typeLabel(single.type) : trFmt("Selection ({v0})", { v0: selected.length }, uiLang)}
              </strong>
              {(selected.length > 1 || filterShown) && (
                <select
                  className="prop-filter"
                  aria-label={tr("Filter:")}
                  data-testid="props-type-filter"
                  value={filterShown ? filterShown.type : 'ALL'}
                  onChange={(e) => {
                    const type = e.target.value;
                    if (type === 'ALL') {
                      if (filterShown) onSelectIds(new Set(spaceObjects.filter((x) => filterShown.from.has(x.id)).map((x) => x.id)));
                      setFilter(null);
                      return;
                    }
                    // Narrowing again keeps the first selection, so "All" brings back everything that was selected.
                    const picked = new Set(selected.filter((x) => x.type === type).map((x) => x.id));
                    setFilter({ type, from: filterShown ? filterShown.from : new Set(selected.map((x) => x.id)), picked });
                    onSelectIds(picked);
                  }}
                >
                  <option value="ALL">{tr("All (")}{filterShown ? spaceObjects.filter((x) => filterShown.from.has(x.id)).length : selected.length})</option>
                  {Array.from(typeCounts.entries()).map(([t, c]) => (
                    <option key={t} value={t}>
                      {tr("Filter:")} {typeLabel(t)} ({c})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {dimOnIsoView && (
              <p className="prop-hint" data-testid="isolink-dimension-note">
                {tr("On a linked iso view: shows the drawn (projected) length, not the true length of the part.")}
              </p>
            )}
            {isoLinkView && (
              <div className="prop-section" data-testid="isolink-properties">
                <div className="prop-section-title">{tr("Linked iso view")}</div>
                <div className="prop-kv"><span>{tr("Projection")}</span><strong>{commandOptionLabel(ISOLINK_MODE_LABEL[isoLinkView.mode], 'ISOLINK', uiLang)}</strong></div>
                <div className="prop-kv"><span>{tr("Originals")}</span><strong>{isoLinkView.sourceIds.length}</strong></div>
                <p className="prop-hint">{tr("Follows its originals: edit those, and move or delete the whole view freely.")}</p>
                {onIsoLinkAction && (
                  <div className="prop-actions" data-testid="isolink-properties-actions" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                    {([['Switch projection', 'SWITCH'], ['Add originals', 'ADD'], ['Remove originals', 'REMOVE'], ['Select originals', 'ORIGINALS'], ['Break link', 'BREAK']] as const).map(([label, kw]) => (
                      <button
                        key={kw}
                        type="button"
                        className="mini-btn"
                        data-isolink-action={kw}
                        style={{ height: 'auto', minHeight: 24, whiteSpace: 'normal', lineHeight: 1.2, padding: '3px 6px', overflow: 'visible' }}
                        onClick={() => onIsoLinkAction(isoLinkView.id, kw)}
                      >
                        {commandOptionLabel(label, 'ISOLINK', uiLang)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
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
            <GroupProperties
              doc={doc}
              selected={selected}
              uiLang={uiLang}
              disabled={allLocked}
              onUpdateDoc={onUpdateDoc ? (patch) => onUpdateDoc(patch) : undefined}
              onSelectIds={onSelectIds}
              renderNameField={(f) => (
                <DraftTextField value={f.value} onCommit={f.onCommit} placeholder={f.placeholder} ariaLabel={f.ariaLabel} id="props-group-name" />
              )}
            />
            {/* GENERAL PROPERTIES */}
            {anyLocked && (
              <div className="prop-hint" style={{ color: 'var(--amber)', marginBottom: 6 }}>
                🔒 {allLocked ? (selected.length > 1 ? tr('The selected objects are on locked layers (read-only).') : tr('Selected object is on a locked layer (read-only).')) : tr('Some selected objects are on locked layers and will be skipped.')}
              </div>
            )}
            {showFormatFirst && (
              <div className="prop-section">
                <div className="prop-section-title">{tr('Dimension format')}</div>
                <div className="prop-kv" data-testid="prop-dim-text"><span>{tr("Dimension Text")}</span><strong>{computeDimensionGeometry(single, doc).label}</strong></div>
                {dimensionFields()}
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
                  {layerShown === '*VARIES*' && <option value="*VARIES*">{tr("Varies")}</option>}
                  {doc.layers.map((l) => (
                    <option key={l.name} value={l.name}>{l.name}</option>
                  ))}
                </select>
              </div>

              <div className="prop-row">
                <label>{tr("Color")}</label>
                <select
                  aria-label={tr("Color")}
                  disabled={allLocked}
                  value={colorShown}
                  onChange={(e) => {
                    const color = e.target.value;
                    if (color === '*VARIES*') return;
                    updateUnlockedSelected((ent) => ({ ...ent, color, colorAci: undefined, colorTrueColor: undefined }));
                  }}
                >
                  {colorShown === '*VARIES*' && <option value="*VARIES*">{tr("Varies")}</option>}
                  <option value="BYLAYER">{tr("ByLayer")}</option>
                  <option value="BYBLOCK">{tr("ByBlock")}</option>
                  {colorShown !== '*VARIES*' && colorShown !== 'BYLAYER' && colorShown !== 'BYBLOCK' &&
                    !CAD_SWATCH_PALETTE.some(sw => sw.hex === colorShown) && (
                      <option value={colorShown}>{colorShown}</option>
                    )}
                  {CAD_SWATCH_PALETTE.map((sw) => (
                    <option key={sw.hex} value={sw.hex}>{tr(sw.name, 'color')}</option>
                  ))}
                </select>
              </div>

              <div className="prop-row">
                <label>{tr("Linetype")}</label>
                {(() => {
                  const ltShown = commonVal((e) => e.linetype);
                  // A file's own linetype name (DASHED_X, FENCELINE1) is shown as it is; the stored name never changes here.
                  const ownName = ltShown === '*VARIES*' ? undefined : commonVal((e) => linetypeOwnName(e.linetype, e.linetypeName, doc.settings));
                  const own = ownName !== '*VARIES*' ? ownName : undefined;
                  return (
                    <select
                      aria-label={tr("Linetype")}
                      disabled={allLocked}
                      value={own ? OWN_LINETYPE_VALUE + own : String(ownName === '*VARIES*' ? ownName : ltShown)}
                      onChange={(e) => {
                        const lt = e.target.value as LinetypeName;
                        if ((lt as string) === '*VARIES*' || e.target.value.startsWith(OWN_LINETYPE_VALUE)) return;
                        updateUnlockedSelected((ent) => {
                          const { linetypeName: _fileName, ...rest } = ent;
                          return { ...rest, linetype: lt } as CadEntity;
                        });
                      }}
                    >
                      {(ltShown === '*VARIES*' || ownName === '*VARIES*') && <option value="*VARIES*">{tr("Varies")}</option>}
                      {own && <option value={OWN_LINETYPE_VALUE + own}>{own}</option>}
                      <option value="BYLAYER">{linetypeOptionText(tr, 'BYLAYER')}</option>
                      {ALL_LINETYPES.map((lt) => (
                        <option key={lt} value={lt}>{linetypeOptionText(tr, lt)}</option>
                      ))}
                    </select>
                  );
                })()}
              </div>

              {doc.plotStyleMode === 'stb' && (doc.stbTable?.length ?? 0) > 0 && (
                <div className="prop-row">
                  <label>{tr("Plot Style")}</label>
                  <select
                    aria-label={tr("Plot Style")}
                    disabled={allLocked}
                    value={String(commonVal((e) => e.plotStyleName ?? 'BYLAYER'))}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '*VARIES*') return;
                      updateUnlockedSelected((ent) => ({ ...ent, plotStyleName: val === 'BYLAYER' ? undefined : val }));
                    }}
                  >
                    {commonVal((e) => e.plotStyleName ?? 'BYLAYER') === '*VARIES*' && <option value="*VARIES*">{tr("Varies")}</option>}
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
                  aria-label={tr("Lineweight")}
                  disabled={allLocked}
                  value={String(commonVal((e) => e.lineweight))}
                  onChange={(e) => {
                    const lw = parseFloat(e.target.value);
                    if (Number.isNaN(lw)) return;
                    updateUnlockedSelected((ent) => ({ ...ent, lineweight: lw }));
                  }}
                >
                  {commonVal((e) => e.lineweight) === '*VARIES*' && <option value="*VARIES*">{tr("Varies")}</option>}
                  <option value="-1">{tr("ByLayer")}</option>
                  <option value="-2">{tr("ByBlock")}</option>
                  {commonVal((e) => e.lineweight) === -3 && <option value="-3">{tr("Default")}</option>}
                  {lineweightChoices(commonVal((e) => e.lineweight)).map((w) => (
                    <option key={w} value={w}>{w.toFixed(2)} mm</option>
                  ))}
                </select>
              </div>

              {notes.length > 0 && (
                <fieldset disabled={notes.every(e => isEntityLocked(e, doc))}
                  style={{ border: 0, padding: '6px 0', margin: 0, minWidth: 0 }}>
                  <label style={{ display: 'flex', alignItems: 'start', gap: 6, lineHeight: 1.4 }}>
                    <input type="checkbox" checked={paperOn}
                      ref={box => { if (box) box.indeterminate = paperMixed; }}
                      onChange={event => {
                        const on = event.target.checked;
                        const ratio = on ? mainViewRatio(doc) : undefined;
                        updateUnlockedSelected(e => setPaperHeight(doc, e,
                          on ? e.paperHeightMm ?? (inInches ? 2.54 : 2.5) : undefined, ratio));
                      }} />
                    {tr('Same height on paper at every scale')}
                  </label>
                  {(paperOn || paperMixed) && (
                    <div className="prop-row col" style={{ marginTop: 6, gap: 3 }}>
                      <label>{paperLabel}</label>
                      <DraftNumberInput label={paperLabel} value={commonHeight} placeholder={tr('Varies')}
                        step={inInches ? 0.01 : 0.1} onFocus={() => setNotice(null)}
                        onNotANumber={() => setNotice({ text: trFmt('{field} must be a number.', { field: paperLabel }, uiLang), error: true })}
                        onCommit={value => {
                          const mm = value * unitMm;
                          if (!validPaperHeight(mm)) {
                            setNotice({ text: trFmt(numberRuleError('positive', value) ?? '{field} must be a number.', { field: paperLabel }, uiLang), error: true });
                            return;
                          }
                          const ratio = mainViewRatio(doc);
                          updateUnlockedSelected(e => setPaperHeight(doc, e, mm, ratio));
                        }} />
                    </div>
                  )}
                </fieldset>
              )}
              {single && numField('LT Scale', single.ltscale, (v) => updateSingle((c) => { c.ltscale = Math.max(0.05, v); }), 0.1,
                tr('Tab applies the value and moves to the next field. Enter applies it and moves to the command line. Esc cancels the edit.'))}
              {single && numField('Transp %', Math.round((single.transparency ?? 0) * 100), (v) => updateSingle((c) => { c.transparency = Math.max(0, Math.min(0.9, v / 100)); }), 5)}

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
                            onChange={(e) => {
                              const checked = e.target.checked;
                              updateSingle((c) => {
                                if (c.type === 'insert') setInsertFlip(doc, c, param, checked);
                              });
                            }}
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
                            `${tr(param.name, 'dynamicParam')}${openingSize ? '' : ' offset'} (${openingSize ? measuredIn : doc.settings.units})`,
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
                    {trFmt('"{name}" has no fields (e.g. a seat number) yet.', { name: siteBlockLabel(single.blockName, tr('Scale bar')) }, uiLang)}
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
                    <DraftTextField
                      key={`${single.id}:cutPartName`}
                      ariaLabel={tr("Part name")}
                      placeholder={tr("Panel 1, 2, …")}
                      disabled={singleLocked}
                      value={single.cutListMeta?.partName ?? ''}
                      onCommit={(v) =>
                        updateSingle((c) => {
                          setCutMeta(c, { partName: v.trim() ? v : undefined });
                        })
                      }
                    />
                  </div>
                  <div className="prop-row">
                    <label>{tr("Quantity")}</label>
                    <DraftNumberInput
                      label={tr("Quantity")}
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
                    <label title={tr("Direction of the wood grain: 0° = along X, 90° = along Y. Length is measured along the grain. Leave it empty when the material has no grain (MDF, acrylic): the part may then turn freely in nesting. A part with a grain lies along the sheet's grain in nesting.")}>{tr("Grain (°)")}</label>
                    <DraftTextField
                      key={`${single.id}:cutGrain`}
                      placeholder={tr("— (none)")}
                      ariaLabel={tr("Grain (°)")}
                      disabled={singleLocked}
                      value={single.cutListMeta?.grainAngleDeg !== undefined ? String(single.cutListMeta.grainAngleDeg) : ''}
                      onCommit={(v) =>
                        updateSingle((c) => {
                          // Empty = no grain; 0° is a fixed grain along X (it used to mean "none" and was not kept).
                          const raw = v.trim().replace(/°$/, '').replace(',', '.');
                          const n = raw === '' ? Number.NaN : Number(raw);
                          if (raw !== '' && !Number.isFinite(n)) return;
                          setCutMeta(c, { grainAngleDeg: Number.isFinite(n) ? Math.round((((n % 180) + 180) % 180) * 1e6) / 1e6 % 180 : undefined });
                        })
                      }
                    />
                  </div>
                  <div className="prop-row">
                    <label>{tr("Material")}</label>
                    <DraftTextField
                      key={`${single.id}:cutMaterial`}
                      ariaLabel={tr("Material")}
                      placeholder={tr("(as chosen in CUTLIST)")}
                      disabled={singleLocked}
                      value={single.cutListMeta?.material ?? ''}
                      onCommit={(v) =>
                        updateSingle((c) => {
                          setCutMeta(c, { material: v.trim() ? v : undefined });
                        })
                      }
                    />
                  </div>
                  <div className="prop-row">
                    <label>{tr("Thickness (")}{doc.settings.units})</label>
                    <DraftNumberInput
                      label={`${tr("Thickness (")}${doc.settings.units})`}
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
                    <DraftTextField
                      key={`${single.id}:url`}
                      ariaLabel={tr("Hyperlink")}
                      disabled={singleLocked}
                      style={{ flex: 1, minWidth: 0 }}
                      placeholder="https://..."
                      value={single.url ?? ''}
                      onCommit={(v) => updateSingle((c) => { c.url = v.trim() || undefined; })}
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
                    {inInches && doc.activeSpace === 'model' && metrics?.length !== undefined && metrics.length > 0 &&
                      numField('Length', metrics.length, (value) => {
                        if (!lineEndAtLength(single, value)) { setInvalidLength({ label: 'Length', nonPositive: true }); return; }
                        updateSingle(c => {
                          if (c.type === 'line') c.p2 = lineEndAtLength(c, value) ?? c.p2;
                        }, `${tr('Length')} ${formatNumberForInput(metrics.length!)} → ${formatNumberForInput(value)} ${doc.settings.units}`);
                      }, 0.125)}
                    {lineInches > 0 && <div className="prop-hint" style={{ textAlign: 'right' }}>
                      {architecturalReading(lineInches, doc.dimStyle)}
                    </div>}
                  </>
                )}

                {single.type === 'point' && (
                  <>
                    {/* billede-placering-01 (User Test): an imported survey point shows where it is. */}
                    {numField('Pos X', single.position.x, (v) => updateSingle((c) => { if (c.type === 'point') c.position.x = v; }))}
                    {numField('Pos Y', single.position.y, (v) => updateSingle((c) => { if (c.type === 'point') c.position.y = v; }))}
                  </>
                )}

                {single.type === 'circle' && (
                  <>
                    {numField('Center X', single.center.x, (v) => updateSingle((c) => { if (c.type === 'circle') c.center.x = v; }))}
                    {numField('Center Y', single.center.y, (v) => updateSingle((c) => { if (c.type === 'circle') c.center.y = v; }))}
                    {roundFields(true)}
                  </>
                )}

                {single.type === 'arc' && (
                  <>
                    {numField('Center X', single.center.x, (v) => updateSingle((c) => { if (c.type === 'arc') c.center.x = v; }))}
                    {numField('Center Y', single.center.y, (v) => updateSingle((c) => { if (c.type === 'arc') c.center.y = v; }))}
                    {roundFields(true)}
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
                        disabled={fixedPolyline}
                        onChange={(e) => {
                          if (e.target.checked) closePolyline();
                          else updateSingle(c => { if (c.type === 'polyline') c.closed = false; });
                        }}
                      />
                    </div>
                    {fixedPolyline && <p className="prop-hint">{trUi('Nothing changed. Unlock the fixed point or object first.', uiLang, 'cmd.history')}</p>}
                    {closePlan?.kind === 'ask' && (
                      <div role="group" aria-label={tr("Closed")} data-testid="props-close-gap"
                        style={{ display: 'grid', gap: 5, marginBottom: 8 }}
                        onKeyDown={e => {
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            setPendingClose(null);
                            document.getElementById(`${checkUid}-3`)?.focus();
                          }
                        }}>
                        <strong role="status">{tr("Gap")} {Number(closePlan.gap.toPrecision(6))} {measuredIn}</strong>
                        {closePlan.tolerance != null && (
                          <button type="button" className="mini-btn" onClick={() => closePolyline('merge')}>
                            {tr("Move end to start")}
                          </button>
                        )}
                        <button type="button" className="mini-btn" onClick={() => closePolyline('segment')}>
                          {tr("Close with a segment")}
                        </button>
                        {onJoinMore && doc.activeSpace === 'model' && (
                          <button type="button" className="mini-btn" onClick={() => {
                            setPendingClose(null);
                            onJoinMore(single.id);
                          }}>{tr("Select more objects")} (JOIN)</button>
                        )}
                        <button type="button" className="mini-btn" autoFocus onClick={() => setPendingClose(null)}>
                          {tr("Cancel")}
                        </button>
                      </div>
                    )}
                    {polylineWidthField()}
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
                    {numField('Pos X', single.position.x, (v) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.position.x = v; }))}
                    {numField('Pos Y', single.position.y, (v) => updateSingle((c) => { if (c.type === 'text' || c.type === 'mtext') c.position.y = v; }))}
                    {textHeightRotation()}
                    <div className="prop-row">
                      <label>{tr("Font")}</label>
                      <select
                        value={
                          single.fontFamily ??
                          (single.styleName
                            ? doc.textStyles?.find((s) => s.name.toLowerCase() === single.styleName!.toLowerCase())?.fontFamily
                            : undefined) ??
                          'sans'
                        }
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
                    {textStyleFields(single.type === 'text')}
                  </>
                )}

                {single.type === 'hatch' && hatchFields()}

                {single.type === 'dimension' && (
                  <>
                    <div className="prop-kv"><span>{tr("Dim Type")}</span><strong>{single.dimType.toUpperCase()}</strong></div>
                    {!showFormatFirst && <div className="prop-kv" data-testid="prop-dim-text"><span>{tr("Dimension Text")}</span><strong>{computeDimensionGeometry(single, doc).label}</strong></div>}
                    <div className="prop-row">
                      <label>{tr("Override")}</label>
                      <DraftTextField
                        key={single.id}
                        editField="override"
                        ariaLabel={tr("Override")}
                        disabled={singleLocked}
                        placeholder={tr("Auto value")}
                        value={single.textOverride ?? ''}
                        onCommit={(v) => updateSingle((c) => {
                          if (c.type === 'dimension') {
                            const nextVal = v || undefined;
                            if (nextVal !== c.textOverride) {
                              c.textOverride = nextVal;
                              delete c.holeCountRefs;
                              delete c.holePartIds;
                            }
                          }
                        })}
                      />
                    </div>
                    {!single.paperHeightMm && numField('Dim Scale', single.dimScale ?? resolveDimStyle(single, doc).scale, (v) => updateSingle((c) => {
                      if (c.type !== 'dimension' || !(v >= 0.001)) return;
                      const updated = setDimScaleOverride(c, doc, v);
                      if (updated.dimScale === undefined) delete c.dimScale;
                      else c.dimScale = updated.dimScale;
                    }), 0.1)}
                    {!showFormatFirst && dimensionFields()}
                    {dimensionTextMovable(single) && (
                      <div className="prop-row col" data-testid="props-dim-text-place">
                        <p className="prop-hint" style={{ margin: '2px 0 4px' }}>
                          {single.userTextPos ? tr("The value has been moved. Click its grip, then click where it should go.") : tr("Click the grip on the value, then click where it should go, for example outside the dimension line.")}
                        </p>
                        {single.userTextPos && (
                          <button
                            type="button"
                            className="mini-btn"
                            data-testid="props-dim-text-reset-btn"
                            disabled={singleLocked}
                            onClick={() => updateSingle((c) => { if (c.type === 'dimension') delete c.userTextPos; })}
                          >
                            {tr("Put value back in place")}
                          </button>
                        )}
                      </div>
                    )}
                  </>
                )}

                {single.type === 'leader' && (() => {
                  const lStyle = single.styleName
                    ? doc.textStyles?.find((s) => s.name.toLowerCase() === single.styleName!.toLowerCase())
                    : undefined;
                  return (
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
                    {!single.paperHeightMm && numField('Text Height', single.textHeight, (v) => updateSingle((c) => { if (c.type === 'leader' && v > 0 && c.textHeight !== v) { c.textHeight = v; delete c.standardHeight; } }))}
                    {sharedSelect('Text Style', (e) => (e.type === 'leader' ? e.styleName ?? defaultTextStyle : ''), textStyleOptions, applyLeaderTextStyle)}
                    <div className="prop-row">
                      <label>{tr("Font")}</label>
                      <select
                        value={single.fontFamily ?? lStyle?.fontFamily ?? 'sans'}
                        onChange={(e) => updateSingle((c) => { if (c.type === 'leader') c.fontFamily = e.target.value as 'sans' | 'mono' | 'serif'; })}
                      >
                        <option value="sans">{tr("Sans (Inter/Arial)")}</option>
                        <option value="mono">{tr("Monospace (ISO)")}</option>
                        <option value="serif">{tr("Serif (Roman)")}</option>
                      </select>
                    </div>
                    <div className="prop-row">
                      <label htmlFor={`${checkUid}-lbold`}>{tr("Bold")}</label>
                      <input id={`${checkUid}-lbold`} type="checkbox" checked={Boolean(single.bold ?? lStyle?.bold)} onChange={(e) => updateSingle((c) => { if (c.type === 'leader') c.bold = e.target.checked; })} />
                    </div>
                    <div className="prop-row">
                      <label htmlFor={`${checkUid}-litalic`}>{tr("Italic")}</label>
                      <input id={`${checkUid}-litalic`} type="checkbox" checked={Boolean(single.italic ?? lStyle?.italic)} onChange={(e) => updateSingle((c) => { if (c.type === 'leader') c.italic = e.target.checked; })} />
                    </div>
                    {numField('Width Factor', single.widthFactor ?? lStyle?.widthFactor ?? 1, (v) => updateSingle((c) => { if (c.type === 'leader' && v > 0) c.widthFactor = v; }), 0.1)}
                    {numField('Oblique (°)', single.obliqueDeg ?? lStyle?.obliqueDeg ?? 0, (v) => updateSingle((c) => { if (c.type === 'leader') c.obliqueDeg = v; }), 1)}
                  </>
                  );
                })()}

                {single.type === 'insert' && (
                  <>
                    <div className="prop-kv"><span>{tr("Block Name")}</span><strong>{siteBlockLabel(single.blockName, tr('Scale bar'))}</strong></div>
                    <div className="prop-kv" data-testid="prop-clip-status">
                      <span>{tr("Clipped")}</span>
                      <strong>
                        {single.clipPolygon?.length
                          ? `${tr("Yes")} ✂`
                          : entityClipIsOff(single)
                            ? tr("Off")
                            : tr("No")}
                      </strong>
                    </div>
                    {entityHasClip(single) && (
                      <div className="prop-row" data-testid="prop-clip-actions">
                        <label>{tr("Clip Boundary")}</label>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={singleLocked}
                            onClick={() => {
                              const nextOff = Boolean(single.clipPolygon?.length);
                              onUpdateEntities((e) => (e.id === single.id && e.type === 'insert' ? withInsertClipOff(e, nextOff, doc) ?? e : e));
                            }}
                          >
                            {single.clipPolygon?.length ? tr("Off") : tr("On")}
                          </button>
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={singleLocked}
                            onClick={() => {
                              onUpdateEntities((e) => (e.id === single.id && e.type === 'insert' ? withInsertClip(e, undefined) : e));
                            }}
                          >
                            {tr("Remove Clip")}
                          </button>
                        </div>
                      </div>
                    )}
                    {numField('Pos X', single.position.x, (v) => updateInsertPlacement((c) => { c.position.x = v; }))}
                    {numField('Pos Y', single.position.y, (v) => updateInsertPlacement((c) => { c.position.y = v; }))}
                    {insertFields()}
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

                {single.type === 'table' && (() => {
                  const diags = tableDiagnostics ?? new Map<string, TableFormulaCellDiagnostic>();
                  const activeCell =
                    focusedTableCell && focusedTableCell.entityId === single.id && focusedTableCell.row < single.rows && focusedTableCell.col < single.cols
                      ? focusedTableCell
                      : null;
                  const diagList = Array.from(diags.values());
                  const activeDiag: TableFormulaCellDiagnostic | null = (() => {
                    if (diagList.length === 0) return null;
                    if (activeCell) {
                      const direct = diags.get(`${activeCell.row},${activeCell.col}`);
                      if (direct) return direct;
                      const byCause = diagList.find(
                        (d) =>
                          (d.causeCell && d.causeCell.row === activeCell.row && d.causeCell.col === activeCell.col) ||
                          (d.otherCell && d.otherCell.row === activeCell.row && d.otherCell.col === activeCell.col),
                      );
                      if (byCause) return byCause;
                    }
                    return diagList[0];
                  })();
                  const formattedDiag = activeDiag ? formatTableFormulaDiagnostic(activeDiag, uiLang) : null;

                  // Keep rendering instant on huge tables: the initial rows + active row + error/cause rows.
                  const visibleRowSet = new Set<number>();
                  for (let r = 0; r < Math.min(single.rows, PROPERTIES_TABLE_ROWS); r++) visibleRowSet.add(r);
                  if (activeCell) visibleRowSet.add(activeCell.row);
                  let extraErrRows = 0;
                  for (const d of diagList) {
                    if (!visibleRowSet.has(d.row) && extraErrRows < 10) {
                      visibleRowSet.add(d.row);
                      extraErrRows++;
                    }
                    if (d.jumpTarget && d.jumpTarget.row < single.rows && !visibleRowSet.has(d.jumpTarget.row) && extraErrRows < 12) {
                      visibleRowSet.add(d.jumpTarget.row);
                      extraErrRows++;
                    }
                  }
                  const visibleRows = Array.from(visibleRowSet).sort((a, b) => a - b);

                  const commitTableCell = (ri: number, ci: number, nextVal: string) => {
                    if (singleLocked || single.bomBinding) return;
                    if (single.worksheetBinding?.bidirectional && ri >= 1 && onUpdateDoc) {
                      onUpdateDoc((d) => {
                        const res = editLiveWorksheetCell(d, single.id, ri, ci, nextVal);
                        return res.updatedEntityId ? res.doc : d;
                      });
                      return;
                    }
                    const fKey = `${ri},${ci}`;
                    onUpdateEntities((ent) => {
                      if (ent.id !== single.id || ent.type !== 'table' || isEntityLocked(ent, doc)) return ent;
                      const nextCells = ent.cells.map((r, rIdx) =>
                        rIdx === ri ? r.map((cell, cIdx) => (cIdx === ci ? nextVal : cell)) : r,
                      );
                      const nextFormulas = { ...(ent.formulas ?? {}) };
                      const a1Key = tableCellRefKey(ri, ci);
                      if (nextVal.trim().startsWith('=')) {
                        nextFormulas[fKey] = nextVal.trim();
                        delete nextFormulas[a1Key];
                      } else {
                        delete nextFormulas[fKey];
                        delete nextFormulas[a1Key];
                      }
                      return evaluateTableFormulas(
                        { ...ent, cells: nextCells, formulas: nextFormulas },
                        { decimalSeparator: tableDecimalSep },
                      );
                    });
                  };

                  const focusCellInGrid = (row: number, col: number) => {
                    if (row < 0 || row >= single.rows || col < 0 || col >= single.cols) return;
                    const nextCell = { entityId: single.id, row, col };
                    setFocusedTableCell(nextCell);
                    onActiveTableCellChange?.(nextCell);
                    requestAnimationFrame(() => {
                      const el = panelRef.current?.querySelector<HTMLInputElement>(`[data-dblclick-field="cell-${row}-${col}"]`);
                      if (el && !el.disabled) {
                        el.focus({ preventScroll: true });
                        el.select();
                        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                      }
                    });
                  };

                  const activeFormulaKey = activeCell ? `${activeCell.row},${activeCell.col}` : '';
                  const activeA1Key = activeCell ? tableCellRefKey(activeCell.row, activeCell.col) : '';
                  const activeFormula = activeCell ? (single.formulas?.[activeFormulaKey] ?? single.formulas?.[activeA1Key]) : undefined;
                  const activeRawVal = activeCell ? (single.cells[activeCell.row]?.[activeCell.col] ?? '') : '';
                  const activeEditVal = activeFormula ?? activeRawVal;

                  return (
                  <>
                    <div className="prop-row col">
                      <label htmlFor="prop-table-title">{tr("Title")}</label>
                      <DraftTextField key={single.id} id="prop-table-title" editField="title" disabled={singleLocked} value={single.title ?? ''} title={single.title} onCommit={(v) => updateSingle((c) => { if (c.type === 'table') c.title = v; })} />
                    </div>
                    {!single.paperHeightMm && numField('Text Height', single.textHeight, (v) => updateSingle((c) => {
                      if (c.type === 'table' && v > 0) {
                        const resized = resizeTableForTextHeight(c, v, { evaluateText: (raw) => evaluateFieldText(raw, doc, c) });
                        if (c.textHeight !== resized.textHeight) delete c.standardHeight;
                        c.textHeight = resized.textHeight;
                        c.colWidths = resized.colWidths;
                        c.rowHeights = resized.rowHeights;
                      }
                    }))}
                    <div className="prop-kv"><span>{tr("Grid")}</span><strong>{single.rows} × {single.cols}</strong></div>
                    {activeCell && (
                      <div className="prop-table-formula-bar" data-testid="prop-table-active-cell">
                        <span className="prop-table-cell-ref" data-testid="prop-table-active-ref">{activeA1Key}</span>
                        <DraftTextField
                          key={`${single.id}-bar-${activeCell.row}-${activeCell.col}`}
                          testId="prop-table-formula-bar-input"
                          ariaLabel={trFmt('Cell {cell}', { cell: activeA1Key }, uiLang)}
                          disabled={singleLocked || !!single.bomBinding}
                          value={activeEditVal}
                          onDraftChange={(v) => setTableCellDraft(v === null ? null : { entityId: single.id, row: activeCell.row, col: activeCell.col, value: v })}
                          onCommit={(nextVal) => commitTableCell(activeCell.row, activeCell.col, nextVal)}
                        />
                        {activeFormula && (
                          <span
                            className={`prop-table-cell-eval${diags.has(activeFormulaKey) ? ' is-error' : ''}`}
                            data-testid="prop-table-active-eval"
                            title={activeRawVal}
                          >
                            {activeRawVal}
                          </span>
                        )}
                      </div>
                    )}
                    {single.rows > visibleRows.length && <div className="prop-table-preview-note">{trFmt('Showing the first {v0} rows', { v0: PROPERTIES_TABLE_ROWS }, uiLang)}</div>}
                    <div
                      key={single.id}
                      className="prop-table-grid"
                      data-fit-cols={single.cols <= 4 ? 'true' : 'false'}
                      role="region"
                      aria-label={tr("Table cells")}
                      tabIndex={0}
                    >
                      <div className="prop-table-grid-header" aria-hidden="true">
                        <span className="prop-table-row-num" />
                        {Array.from({ length: single.cols }, (_, ci) => (
                          <span key={ci} className="prop-table-col-head">{tableColLetters(ci)}</span>
                        ))}
                      </div>
                      <div className="prop-table-grid-row prop-table-colwidths-row" aria-label={tr("Column Widths")}>
                        <span className="prop-table-row-num" />
                        {single.colWidths.slice(0, single.cols).map((cw, ci) => (
                          <DraftNumberInput
                            key={`cw-${ci}`}
                            value={cw}
                            step={1}
                            disabled={singleLocked}
                            label={trFmt('Column {v0} width', { v0: ci + 1 }, uiLang)}
                            onCommit={(nextW) => updateSingle((c) => {
                              if (c.type === 'table' && nextW > 0) {
                                c.colWidths = c.colWidths.map((w, idx) => (idx === ci ? Math.max(0.001, nextW) : w));
                              }
                            })}
                          />
                        ))}
                      </div>
                      {visibleRows.map((ri) => {
                        const row = single.cells[ri] ?? [];
                        return (
                        <div key={ri} className="prop-table-grid-row" data-table-row={ri}>
                          <span className="prop-table-row-num" aria-hidden="true">{ri + 1}</span>
                          {Array.from({ length: single.cols }, (_, ci) => {
                            const val = row[ci] ?? '';
                            const fKey = `${ri},${ci}`;
                            const a1Key = tableCellRefKey(ri, ci);
                            const display = single.formulas?.[fKey] ?? single.formulas?.[a1Key] ?? val;
                            const cellDiag = diags.get(fKey);
                            const isCause = Boolean(
                              activeDiag &&
                              ((activeDiag.causeCell && activeDiag.causeCell.row === ri && activeDiag.causeCell.col === ci) ||
                                (activeDiag.otherCell && activeDiag.otherCell.row === ri && activeDiag.otherCell.col === ci)),
                            );
                            const isFocused = Boolean(activeCell && activeCell.row === ri && activeCell.col === ci);
                            const cellClasses = [
                              cellDiag ? 'is-formula-error' : '',
                              isCause && !cellDiag ? 'is-formula-cause' : '',
                              isFocused ? 'is-cell-active' : '',
                            ].filter(Boolean).join(' ') || undefined;
                            return (
                              <DraftTextField
                                key={ci}
                                editField={`cell-${ri}-${ci}`}
                                ariaLabel={trFmt('Row {v0}, column {v1}', { v0: ri + 1, v1: ci + 1 }, uiLang)}
                                ariaInvalid={cellDiag ? true : undefined}
                                className={cellClasses}
                                title={cellDiag ? formatTableFormulaDiagnostic(cellDiag, uiLang).summary : `${a1Key}: ${display}`}
                                disabled={singleLocked || !!single.bomBinding}
                                value={display}
                                onFocus={() => {
                                  const nextCell = { entityId: single.id, row: ri, col: ci };
                                  setFocusedTableCell(nextCell);
                                  onActiveTableCellChange?.(nextCell);
                                }}
                                onDraftChange={(v) => setTableCellDraft(v === null ? null : { entityId: single.id, row: ri, col: ci, value: v })}
                                onCommit={(nextVal) => commitTableCell(ri, ci, nextVal)}
                              />
                            );
                          })}
                        </div>
                        );
                      })}
                    </div>
                    {activeDiag && formattedDiag && (
                      <div className="prop-table-error-box" data-testid="prop-table-formula-error" role="status">
                        <div className="prop-table-error-head">
                          <strong className="prop-table-error-title">⚠ {formattedDiag.title}</strong>
                          {diagList.length > 1 && (
                            <span className="prop-table-error-chips">
                              {diagList.slice(0, 6).map((d) => (
                                <button
                                  key={`${d.row},${d.col}`}
                                  type="button"
                                  className={`prop-table-error-chip${d.row === activeDiag.row && d.col === activeDiag.col ? ' active' : ''}`}
                                  onClick={() => focusCellInGrid(d.row, d.col)}
                                >
                                  {d.ref}
                                </button>
                              ))}
                            </span>
                          )}
                        </div>
                        <p className="prop-table-error-cause">{formattedDiag.cause}</p>
                        <p className="prop-table-error-fix">{formattedDiag.fix}</p>
                        {!singleLocked && activeDiag.jumpTarget && (
                          <button
                            type="button"
                            className="mini-btn prop-table-error-jump"
                            data-testid="prop-table-error-jump"
                            onClick={() => focusCellInGrid(activeDiag.jumpTarget!.row, activeDiag.jumpTarget!.col)}
                          >
                            {activeDiag.jumpTarget.row === activeDiag.row && activeDiag.jumpTarget.col === activeDiag.col
                              ? trFmt('Edit {cell}', { cell: activeDiag.jumpTarget.ref }, uiLang)
                              : trFmt('Go to {cell}', { cell: activeDiag.jumpTarget.ref }, uiLang)}
                          </button>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      className="mini-btn"
                      style={{ width: '100%' }}
                      onClick={() => {
                        // A cut list opens right in Excel: ';' and decimal commas when the app's or the PC's language
                        // writes a decimal comma, else ',' and points (the line below says which); other tables as before.
                        if (single.cutList) {
                          const blob = new Blob([cutListTableToExcelCsv(single, excelCsvFormatFor(uiLang))], { type: 'text/csv;charset=utf-8' });
                          downloadBlob(blob, cutListCsvFileName(doc, single.cutList.language as AppLanguage));
                          return;
                        }
                        const csv = single.bomBinding
                          ? bomToCsv(boundPartsList(doc, single.bomBinding), single.bomBinding.columns, localeCsvSeparator())
                          : exportTableToCsv(single);
                        const blob = new Blob([csv], { type: 'text/csv' });
                        downloadBlob(blob, `${single.title || 'table'}.csv`);
                      }}
                    >
                      {tr("Export Table CSV")}
                    </button>
                    {single.cutList && (
                      <div className="prop-hint" data-testid="cutlist-csv-format">
                        {excelCsvFormatFor(uiLang) === 'semicolon'
                          ? tr('For Excel with semicolons and decimal commas (Danish, German and other languages with a decimal comma).', 'cutListCsv')
                          : tr('For Excel with commas and decimal points (English).', 'cutListCsv')}{' '}
                        <button
                          type="button"
                          className="mini-btn"
                          style={{ marginTop: 4 }}
                          data-testid="cutlist-csv-other"
                          onClick={() => {
                            const other = otherExcelCsvFormat(excelCsvFormatFor(uiLang));
                            const blob = new Blob([cutListTableToExcelCsv(single, other)], { type: 'text/csv;charset=utf-8' });
                            downloadBlob(blob, cutListCsvFileName(doc, single.cutList!.language as AppLanguage));
                          }}
                        >
                          {excelCsvFormatFor(uiLang) === 'semicolon' ? tr('Save CSV with , and .') : tr('Save CSV with ; and ,')}
                        </button>
                      </div>
                    )}
                  </>
                  );
                })()}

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
                        <DraftTextField key={`${single.id}:tol`} disabled={singleLocked} value={single.toleranceValue} onCommit={(v) => patchTol((c) => { c.toleranceValue = v; }, 'tolerance')} />
                      </div>
                      <div className="prop-row">
                        <label htmlFor={`${checkUid}-9`}>{tr("Diameter Ø")}</label>
                        <input id={`${checkUid}-9`} type="checkbox" checked={single.diameterSymbol} onChange={(e) => patchTol((c) => { c.diameterSymbol = e.target.checked; }, 'tolerance')} />
                      </div>
                      <div className="prop-row">
                        <label>{tr("Datum 1")}</label>
                        <DraftTextField key={`${single.id}:d1`} disabled={singleLocked} value={single.datum1 ?? ''} onCommit={(v) => patchTol((c) => { c.datum1 = v.toUpperCase() || undefined; }, 'datum1')} />
                      </div>
                      <div className="prop-row">
                        <label>{tr("Datum 2")}</label>
                        <DraftTextField key={`${single.id}:d2`} disabled={singleLocked} value={single.datum2 ?? ''} onCommit={(v) => patchTol((c) => { c.datum2 = v.toUpperCase() || undefined; }, 'datum2')} />
                      </div>
                      <div className="prop-row">
                        <label>{tr("Datum 3")}</label>
                        <DraftTextField key={`${single.id}:d3`} disabled={singleLocked} value={single.datum3 ?? ''} onCommit={(v) => patchTol((c) => { c.datum3 = v.toUpperCase() || undefined; }, 'datum3')} />
                      </div>
                      {numField('Height', single.height, (v) => updateSingle((c) => { if (c.type === 'tolerance' && v > 1) c.height = v; }))}
                    </>
                  );
                })()}

                {single.type === 'arctext' && (
                  <>
                    <div className="prop-row">
                      <label>{tr("Text")}</label>
                      <DraftTextField key={`${single.id}:arctext`} disabled={singleLocked} value={single.text} onCommit={(v) => updateSingle((c) => { if (c.type === 'arctext') c.text = v; })} />
                    </div>
                    <div className="prop-row">
                      <label>{tr("Side")}</label>
                      <select value={single.side} onChange={(e) => updateSingle((c) => { if (c.type === 'arctext') c.side = e.target.value as 'convex' | 'concave'; })}>
                        <option value="convex">{tr("Convex (Outside)")}</option>
                        <option value="concave">{tr("Concave (Inside)")}</option>
                      </select>
                    </div>
                    {numField('Height', single.height, (v) => updateSingle((c) => { if (c.type === 'arctext' && v > 0.5 && c.height !== v) { c.height = v; delete c.standardHeight; } }))}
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
                    <div className="prop-kv" data-testid="prop-clip-status">
                      <span>{tr("Clipped")}</span>
                      <strong>
                        {single.clipPolygon?.length
                          ? `${tr("Yes")} ✂`
                          : entityClipIsOff(single)
                            ? tr("Off")
                            : tr("No")}
                      </strong>
                    </div>
                    {entityHasClip(single) && (
                      <div className="prop-row" data-testid="prop-clip-actions">
                        <label>{tr("Clip Boundary")}</label>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={singleLocked}
                            onClick={() => {
                              const nextOff = Boolean(single.clipPolygon?.length);
                              onUpdateEntities((e) => (e.id === single.id && e.type === 'xref' ? setXrefClipOff(e, nextOff) ?? e : e));
                            }}
                          >
                            {single.clipPolygon?.length ? tr("Off") : tr("On")}
                          </button>
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={singleLocked}
                            onClick={() => {
                              onUpdateEntities((e) => (e.id === single.id && e.type === 'xref' ? clipXrefEntity(e, undefined) : e));
                            }}
                          >
                            {tr("Remove Clip")}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}

                {single.type === 'image' && (
                  <>
                    <div className="prop-kv"><span>{tr("Image")}</span><strong>{single.name}</strong></div>
                    {entityHasClip(single) && (
                      <>
                        <div className="prop-kv" data-testid="prop-clip-status">
                          <span>{tr("Clipped")}</span>
                          <strong>{single.clipPolygon?.length ? `${tr("Yes")} ✂` : tr("Off")}</strong>
                        </div>
                        <div className="prop-row" data-testid="prop-clip-actions">
                          <label>{tr("Clip Boundary")}</label>
                          <div style={{ display: 'flex', gap: 4 }}>
                            <button
                              type="button"
                              className="mini-btn"
                              disabled={singleLocked}
                              onClick={() => {
                                const nextOff = Boolean(single.clipPolygon?.length);
                                onUpdateEntities((e) => (e.id === single.id && e.type === 'image' ? setImageClipOff(e, nextOff) ?? e : e));
                              }}
                            >
                              {single.clipPolygon?.length ? tr("Off") : tr("On")}
                            </button>
                            <button
                              type="button"
                              className="mini-btn"
                              disabled={singleLocked}
                              onClick={() => {
                                onUpdateEntities((e) => (e.id === single.id && e.type === 'image' ? clipImageEntity(e, undefined) : e));
                              }}
                            >
                              {tr("Remove Clip")}
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                    {/* billede-placering-01 (User Test): the corner the picture was placed at, to check or type; a clip moves with it. */}
                    {numField('Pos X', single.position.x, (v) => updateSingle((c) => { if (c.type === 'image') moveImageCorner(c, v - c.position.x, 0); }))}
                    {numField('Pos Y', single.position.y, (v) => updateSingle((c) => { if (c.type === 'image') moveImageCorner(c, 0, v - c.position.y); }))}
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
                    {/* sort-paa-moerkt-01: a scan to draw on stays dimmed (default); a photo or logo can be shown at full strength. */}
                    <div className="prop-row" data-testid="prop-image-underlay" title={tr('On: the image is dimmed on screen so the lines you draw on top stay visible (good for a scan). Off: the image is shown at full strength, as it prints (good for photos and logos).')}>
                      <label htmlFor={`${checkUid}-13`}>{tr('Show as underlay')}</label>
                      <input
                        id={`${checkUid}-13`}
                        type="checkbox"
                        data-testid="prop-image-underlay-toggle"
                        disabled={singleLocked}
                        checked={single.underlay !== false}
                        onChange={(e) => {
                          const on = e.target.checked;
                          updateSingle((c) => { if (c.type === 'image') { if (on) delete c.underlay; else c.underlay = false; } });
                        }}
                      />
                    </div>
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

                </fieldset>
                {sharedNotice}
              </div>
            )}

            {!single && !sharedKind && typeCounts.size > 1 && (
              <p className="prop-hint" data-testid="props-mixed-hint">
                {tr("Mixed selection: choose one type in the list above to edit its sizes.")}
              </p>
            )}

            {/* GEOMETRY SHARED BY SEVERAL SELECTED OBJECTS (same fields as for one object) */}
            {!single && selected.length > 1 && sharedKind && (
              <div className="prop-section" data-testid="props-shared-geometry">
                <div className="prop-section-title">{tr("Geometry")}</div>
                <fieldset disabled={targetsLocked} style={{ border: 'none', padding: 0, margin: 0 }}>
                  {sharedKind === 'round' && roundFields(true)}
                  {sharedKind === 'text' && (
                    <>
                      {textHeightRotation()}
                      {textStyleFields(allText)}
                    </>
                  )}
                  {sharedKind === 'dimension' && dimensionFields()}
                  {sharedKind === 'insert' && insertFields()}
                  {sharedKind === 'polyline' && polylineWidthField()}
                  {sharedKind === 'hatch' && hatchFields()}
                  {sharedKind === 'leader' && leaderSharedFields()}
                </fieldset>
                {sharedNotice}
              </div>
            )}

            {/* COMPUTED MEASUREMENTS */}
            {metrics && Object.keys(metrics).length > 0 && (
              <div className="prop-section">
                <div className="prop-section-title">{tr("Measurements (")}{measuredIn})</div>
                {metrics.length !== undefined && <div className="prop-kv"><span>{tr("Length")}</span><strong>{lineInches && Number(metrics.length.toFixed(prec)) !== metrics.length
                  ? formatNumberForInput(metrics.length) : metrics.length.toFixed(prec)}</strong></div>}
                {metrics.perimeter !== undefined && <div className="prop-kv"><span>{tr("Perimeter")}</span><strong>{metrics.perimeter.toFixed(prec)}</strong></div>}
                {metrics.area !== undefined && <div className="prop-kv"><span>{tr("Area")}</span><strong>{metrics.area.toFixed(prec)} {measuredIn}²</strong></div>}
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
