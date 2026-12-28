import { usePanelState } from './panelUndo';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PlotMemoryHandle } from '@core/plotChoices';
import { AliasEditor } from './AliasEditor';
import { historyLine, historyLineCount } from '@core/historyMessage';
import { trFmt } from '@core/i18n';
import { ToleranceBuilder } from './ToleranceBuilder';
import { NumberInput } from './NumberInput';
import { stashDialogDraft, useDialogDraft } from './dialogDrafts';
import { SectionStylesPanel } from './SectionStylesPanel';
import { DEFAULT_FIELD_EXPR, FIELD_SHORTCUTS, insertFieldAtCursor } from './fieldExprInsert';
import { annotationLayerFor, createVerbFirstPickState, placementBlockedReason, type PlaceEntitiesRequest } from '../engine/annotatePlacement';
import { DEG2RAD, Point2D } from '@geom/index';
import {
  parseAutoCadPlotStyleFile,
  serializeCtbFile,
  serializeStbFile,
} from '@export/index';
import {
  AppLanguage,
  trBi,
  applyTextStyleToDoc,
  bindXrefGroup,
  xbindViewportConflictLines,
  buildEditedDimStyle,
  selectedDimStyle,
  buildEditedTextStyle,
  findDimStyleByName,
  BlockDefinition,
  detachXrefGroup,
  setXrefGroupLoaded,
  xrefLayerGroups,
  type XrefEntity,
  CadDocument,
  CadEntity,
  createId,
  DimStyle,
  DwgCompareResult,
  entityBBox,
  LayoutConfig,
  makeBaseProps,
  PlotStyleEntry,
  restoreLayerState,
  saveLayerState,
  applySpellWordReplacement,
  getLoadedEnglishSpellDictionary,
  loadEnglishSpellDictionary,
  spellCheckDocument,
  spellCheckDocumentReport,
  type EnglishSpellDictionary,
  TableEntity,
  TextStyle,
  upsertDimStyle,
  setCurrentDimStyle,
} from '@core/index';
import { lockedRefusalLine, lockedSkippedLine, splitLocked } from '@core/lockedLayers';
import type { InteractiveConstraintPickSpec } from '@parametric/index';
import { evaluateFieldText, HostHistoryState, refreshDocumentFields, UndoControlMode } from '@scripting/index';
import { ConstraintBuilderPanel, ParametersPanel } from './ParametricPanels';
import { WireReportDialog } from './WireReportDialog';
import { BomDialog, CompareDialog, CountDialog, PreflightDialog, TraceDialog } from './CompareDataDialogs';
import type { CompareSession } from './CompareResultsPanel';
import type { CompareFileFacts } from '@core/compareOrder';
import { AttributesPanel, WBlockPanel } from './BlockXrefPanels';
import type { ActiveCommandState } from '../engine/commandRunner';
import { createClipPickState, createClipState, xbindWithoutLayersLines, type WBlockRequest } from '../engine/blockXrefCommands';
import { SheetsDialog } from './SheetsDialog';
import { PlotStyleHelpRow } from './ColorHexInput';
import type { StandardPartKind } from '@niche/index';
import type { UxCanvasOverlay } from '@renderer/index';
import { useUiI18n } from './UiLanguageContext';

export type V3DialogName =
  | 'parameters'
  | 'constraints'
  | 'scripting'
  | 'compare'
  | 'count'
  | 'extract'
  | 'palettes'
  | 'tolerance'
  | 'styles'
  | 'xref'
  | 'trace'
  | 'layouts'
  | 'spell'
  | 'aliases'
  | 'field'
  | 'attributes'
  | 'preflight'
  | 'wireReport'
  | 'wblock';

export interface V3DialogsProps {
  dialog: V3DialogName;
  initialTab?: string;
  doc: CadDocument;
  otherDocs: CadDocument[];
  otherTabIds?: string[];
  currentTabIndex?: number;
  previousCompare?: CompareSession;
  compareFacts?: { current: CompareFileFacts; others: CompareFileFacts[] };
  /** DWG Compare: the drawing just opened with "Open drawing to compare →". */
  compareOpened?: { tabId: string; n: number } | null;
  selectedIds: Set<string>;
  cursorWorld: Point2D;
  onClose: () => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { preFinalized?: boolean; skipConstraintSolve?: boolean; onOutcome?: (applied: boolean) => void },
  ) => void;
  onLog: (lines: string[]) => void;
  onSelectIds: (ids: Set<string>) => void;
  onAttachXrefFile: () => void;
  onReloadXrefFile?: (xrefId: string) => void;
  /** xref-lag-i-laglisten-01: »Reload all« — one file dialog for every Xref. */
  onReloadAllXrefs?: () => void;
  lispEnv?: Map<string, unknown>;
  undoStack?: CadDocument[];
  redoStack?: CadDocument[];
  hostHistory?: HostHistoryState;
  onApplyScriptHistory?: (
    doc: CadDocument,
    undoStack: CadDocument[],
    redoStack: CadDocument[],
    undoMeta?: { undoGroupStarts?: number[]; undoMarks?: number[]; undoControl?: UndoControlMode; undoAuto?: boolean },
  ) => void;
  onUpdateUndoMeta?: (undoMeta: { undoGroupStarts?: number[]; undoMarks?: number[]; undoControl?: UndoControlMode; undoAuto?: boolean }) => void;
  onRegisterLispCommands?: (cmds: Record<string, string>, nextEnv: Map<string, unknown>) => void;
  onSetCompareOverlay: (res: DwgCompareResult | null) => void;
  /** Keep the finished DWG Compare run on the tab so its non-blocking result panel can show it. */
  onSetCompareSession?: (session: CompareSession | null) => void;
  /** Place a generated table (COUNT / BOM) on the canvas with ghost preview + OSNAP. */
  onStartPlaceTable?: (table: TableEntity, label: string) => void;
  onZoomWindow?: (p1: Point2D, p2: Point2D, options?: { onlyIfClipped?: boolean }) => void;
  /** Verb-first escape hatch: close the dialog, pick objects on the canvas, then reopen it. */
  onStartDialogPick?: (dialog: 'extract' | 'count') => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onRunHostAction?: (action: string, overrideDoc?: CadDocument, keepDirty?: boolean) => void;
  /** Open the Plot PDF dialog again (when PLOTSTYLE was opened from PlotModal). */
  onReturnToPlot?: (sourceId: string) => void;
  onEnterBedit?: (blockName: string) => void;
  onStartPlaceSymbol?: (block: BlockDefinition, displayName: string, scale: number, rotDeg: number) => void;
  /** Canvas-first placement with ghost + OSNAP for annotation objects built in a dialog. */
  onStartPlaceEntities?: (req: PlaceEntitiesRequest) => void;
  /** Section Styles: "Select Objects on Canvas →" pick, then the Section tab reopens. */
  onStartSectionStylePick?: () => void;
  /** Run a command by name (used for "Select Objects on Canvas →" escape hatches). */
  onRunCommand?: (cmd: string) => void;
  onStartConstrainPick?: (spec: InteractiveConstraintPickSpec, preselectedIds?: readonly string[]) => void;
  onOpenSymbolLibrary?: () => void;
  onOpenStandardParts?: (kind?: StandardPartKind) => void;
  onOpenCreateBlock?: () => void;
  activeBeditBlock?: string | null;
  exportDoc?: CadDocument;
  /** Constraint currently selected on the canvas (badge click). */
  selectedConstraintId?: string | null;
  /** Select/flash a constraint on the canvas (from the Parameters list). */
  onFocusConstraint?: (constraintId: string) => void;
  /** ALIASEDIT: shortcuts saved for every drawing, and loaded LISP commands (valid alias targets). */
  userAliases?: Record<string, string>;
  /** False while Scripts & Macros (Preview) is off: "all drawings" shortcuts are dormant then. */
  userAliasesActive?: boolean;
  onSetUserAliases?: (next: Record<string, string>) => void;
  lispCommands?: Record<string, string>;
  /** Start a prepared interactive canvas command (field/grip placement, WBLOCK base point...). */
  onStartCommandState?: (state: ActiveCommandState) => void;
  /** Write a WBLOCK file from the WBLOCK dialog. */
  onWBlockExport?: (req: WBlockRequest) => void;
  onUxOverlayChange?: (overlay: UxCanvasOverlay | null) => void;
  uiLang?: AppLanguage;
  /** The PDF dialog's choices for the active drawing (Publish PDF shares the title-block choice of a model-only drawing). */
  plotMemory?: PlotMemoryHandle;
}

export const V3Dialogs: React.FC<V3DialogsProps> = (props) => {
  switch (props.dialog) {
    case 'parameters': return <ParametersPanel {...props} uiLang={props.uiLang ?? 'en'} />;
    case 'constraints': return <ConstraintBuilderPanel {...props} uiLang={props.uiLang ?? 'en'} />;
    case 'compare': return <CompareDialog {...props} />;
    case 'count': return <CountDialog {...props} />;
    case 'extract': return <BomDialog {...props} />;
    // TOOLPALETTES opens the docked Symbol Library palette.
    case 'palettes': return null;
    case 'tolerance': return <ToleranceModal {...props} />;
    case 'styles': return <StylesModal {...props} />;
    case 'xref': return <XrefModal {...props} />;
    case 'trace': return <TraceDialog {...props} />;
    case 'preflight': return <PreflightDialog {...props} />;
    case 'layouts': return <SheetsDialog {...props} />;
    case 'spell': return <SpellModal {...props} />;
    case 'aliases': return <AliasesModal {...props} />;
    case 'field': return <FieldModal {...props} />;
    case 'attributes': return <AttributesModal {...props} />;
    case 'wireReport': return <WireReportDialog {...props} />;
    case 'wblock':
      return (
        <WBlockPanel
          doc={props.doc}
          selectedIds={props.selectedIds}
          onClose={props.onClose}
          onExport={(req) => props.onWBlockExport?.(req)}
          onStartCommandState={props.onStartCommandState}
        />
      );
  }
};

const ToleranceModal: React.FC<V3DialogsProps> = (props) => <ToleranceBuilder {...props} />;

const StylesModal: React.FC<V3DialogsProps> = ({ initialTab, doc, selectedIds, onClose, onCommitDoc, onLog, onDownloadBlob, onSelectIds, onStartSectionStylePick, onStartCommandState, onReturnToPlot, uiLang }) => {
  const { tr: __tr } = useUiI18n();
  const da = uiLang === 'da';
  const tr = (en: string, dk: string) => trBi(en, dk, uiLang);
  type StylesTab = 'text' | 'dim' | 'layerState' | 'ctb' | 'section';
  const plotReturnSource = initialTab?.startsWith('ctb:plot:') ? initialTab.slice('ctb:plot:'.length) : null;
  // LAYERSTATE and PLOTSTYLE open a focused window for their one task (no text/dim style tabs around it).
  const focusedTask: 'layerState' | 'ctb' | null = initialTab === 'states' ? 'layerState' : (initialTab === 'ctb' || plotReturnSource !== null) ? 'ctb' : null;
  const initTab: StylesTab =
    initialTab === 'dim' ? 'dim' : initialTab === 'states' ? 'layerState' : (initialTab === 'ctb' || plotReturnSource !== null) ? 'ctb' : initialTab === 'section' ? 'section' : 'text';
  const [tab, setTab] = useState<StylesTab>(initTab);
  const [tsBase, setTsBase] = useState<TextStyle | null>(null);
  const [tsName, setTsName] = useState('CustomStyle');
  const [tsFont, setTsFont] = useState<'sans' | 'mono' | 'serif'>('mono');
  const [tsStroke, setTsStroke] = useState<NonNullable<TextStyle['strokeFont']>>('none');
  // "Apply to existing": selected objects when there is a selection, otherwise every matching object.
  // Objects on locked or frozen layers (e.g. a title block) are never restyled.
  const editableLayer = (name: string) => {
    const l = doc.layers.find((x) => x.name === name);
    return !l || (!l.locked && !l.frozen);
  };
  const selectedEnts = doc.entities.filter((e) => selectedIds.has(e.id));
  const scopeEnts = (selectedEnts.length ? selectedEnts : doc.entities).filter((e) => editableLayer(e.layer));
  const textTargets = scopeEnts.filter((e) => e.type === 'text' || e.type === 'mtext' || e.type === 'leader');
  const dimTargets = selectedEnts.filter((e) => e.type === 'dimension' && editableLayer(e.layer));
  const scopeWord = selectedEnts.length ? 'selected' : 'all';
  const scopeLabel = (n: number) => (selectedEnts.length ? `Apply to ${n} selected` : `Apply to all ${n} in drawing`);
  const [applyMsg, setApplyMsg] = useState('');
  const [tsWf, setTsWf] = useState(1);
  const [tsObl, setTsObl] = useState(0);
  const [tsBold, setTsBold] = useState(false);
  const [tsItalic, setTsItalic] = useState(false);

  // DimStyle creator / editor state
  const [initialStyle] = useState(() => selectedDimStyle(doc, selectedIds));
  const [dsBase, setDsBase] = usePanelState<DimStyle>(initialStyle);
  const [dsName, setDsName] = usePanelState(initialStyle.name || 'CustomDim');
  const [dsTextH, setDsTextH] = usePanelState(initialStyle.textHeight);
  const [dsArrow, setDsArrow] = usePanelState(initialStyle.arrowSize);
  const [dsPrec, setDsPrec] = usePanelState(initialStyle.precision);
  const [dsTick, setDsTick] = usePanelState<DimStyle['tickStyle']>(initialStyle.tickStyle);
  const [dsTolMode, setDsTolMode] = usePanelState<NonNullable<DimStyle['toleranceMode']>>(initialStyle.toleranceMode ?? 'none');
  const [dsTolUp, setDsTolUp] = usePanelState(initialStyle.toleranceUpper ?? 0.05);
  const [dsTolLo, setDsTolLo] = usePanelState(initialStyle.toleranceLower ?? 0.05);
  const [dsAlt, setDsAlt] = usePanelState(!!initialStyle.altUnits);

  const loadTextStyleIntoForm = (ts: TextStyle) => {
    setTsBase(ts);
    setTsName(ts.name);
    setTsFont(ts.fontFamily);
    setTsStroke(ts.strokeFont ?? 'none');
    setTsWf(ts.widthFactor);
    setTsObl(ts.obliqueDeg);
    setTsBold(!!ts.bold);
    setTsItalic(!!ts.italic);
  };

  const loadDimStyleIntoForm = (ds: DimStyle) => {
    setDsBase(ds);
    setDsName(ds.name);
    setDsTextH(ds.textHeight);
    setDsArrow(ds.arrowSize);
    setDsPrec(ds.precision);
    setDsTick(ds.tickStyle);
    setDsTolMode(ds.toleranceMode ?? 'none');
    setDsTolUp(ds.toleranceUpper ?? 0.05);
    setDsTolLo(ds.toleranceLower ?? 0.05);
    setDsAlt(Boolean(ds.altUnits));
  };

  const [lsName, setLsName] = useState(`State_${(doc.layerStates?.length ?? 0) + 1}`);
  const [ctbSrc, setCtbSrc] = useState('#ef4444');
  const [ctbOut, setCtbOut] = useState('#000000');
  const [ctbLw, setCtbLw] = usePanelState(0.35);
  const [ctbScreen, setCtbScreen] = usePanelState(100);
  const [stbName, setStbName] = useState('Heavy_Black');
  const [stbOut, setStbOut] = useState('#000000');
  const [stbLw, setStbLw] = usePanelState(0.5);
  const [stbScreen, setStbScreen] = usePanelState(100);
  const [stbGrayscale, setStbGrayscale] = usePanelState(false);

  const dimStyles = doc.dimStyles ?? [doc.dimStyle];
  const textStyles = doc.textStyles ?? [];
  const layerStates = doc.layerStates ?? [];
  const ctbTable = doc.ctbTable ?? [];
  const stbTable = doc.stbTable ?? [];
  const isStbMode = doc.plotStyleMode === 'stb';

  const saveDimStyle = (activate: boolean) => {
    const dsDraft = {
      textHeight: dsTextH,
      arrowSize: dsArrow,
      precision: dsPrec,
      tickStyle: dsTick,
      toleranceMode: dsTolMode,
      toleranceUpper: dsTolUp,
      toleranceLower: dsTolLo,
      altUnits: dsAlt,
    };
    const nextStyle = buildEditedDimStyle(doc, dsBase, dsName, dsDraft);
    loadDimStyleIntoForm(nextStyle);
    onCommitDoc((d) => activate ? setCurrentDimStyle(d, nextStyle) : upsertDimStyle(d, nextStyle), true);
    if (activate) onLog([historyLine('DIMSTYLE: Saved & activated "{style}".', { style: nextStyle.name })]);
  };

  return (
    <>
      <div className="modal-header">
        <h3>
          {focusedTask === 'layerState'
            ? tr('Layer States (LAYERSTATE)', 'Lagtilstande (LAYERSTATE)')
            : focusedTask === 'ctb'
              ? tr('Plot Styles — pen table (PLOTSTYLE)', 'Plot-stile — pennetabel (PLOTSTYLE)')
              : tr('CAD Standards', 'CAD-standarder')}
        </h3>
        <button type="button" onClick={onClose} aria-label={tr('Close dialog', 'Luk vindue')} title={tr('Close (Esc)', 'Luk (Esc)')}>✕</button>
      </div>
      <div className="modal-body">
        {!focusedTask && (
        <div className="mini-row" style={{ marginBottom: 10 }}>
          <button type="button" className={`mini-btn ${tab === 'text' ? 'accent' : ''}`} onClick={() => setTab('text')}>{tr('Text Styles', 'Tekststile')}</button>
          <button type="button" className={`mini-btn ${tab === 'dim' ? 'accent' : ''}`} onClick={() => setTab('dim')}>{tr('Dim Styles', 'Målstile')}</button>
          <button type="button" className={`mini-btn ${tab === 'ctb' ? 'accent' : ''}`} onClick={() => setTab('ctb')}>{tr('CTB Plot Styles', 'CTB-pennetabel')}</button>
          <button type="button" className={`mini-btn ${tab === 'section' ? 'accent' : ''}`} onClick={() => setTab('section')}>{tr('Section Styles', 'Snitstile')}</button>
        </div>
        )}

        {applyMsg && (tab === 'text' || tab === 'dim') && (
          <div role="status" style={{ fontSize: 12, color: 'var(--accent)', marginBottom: 8 }}>{applyMsg}</div>
        )}
        {tab === 'section' && (
          <SectionStylesPanel
            doc={doc}
            selectedCount={selectedIds.size}
            onCommitDoc={onCommitDoc}
            onLog={onLog}
            onAssignToSelection={(st) => {
              const sel = new Set(selectedIds);
              onCommitDoc((d) => ({ ...d, entities: d.entities.map((e) => (sel.has(e.id) ? { ...e, sectionStyleId: st.id } : e)) }), true);
              onLog([historyLineCount(sel.size, 'SECTIONSTYLE: Assigned "{style}" to 1 object.', 'SECTIONSTYLE: Assigned "{style}" to {count} objects.', { style: st.name })]);
              onSelectIds(sel);
              onClose();
            }}
            onPickObjects={onStartSectionStylePick}
          />
        )}

        {tab === 'text' && (
          <div className="grid-2">
            <label>{__tr("Style Name")}<input type="text" value={tsName} onChange={(e) => setTsName(e.target.value)} /></label>
            <label>{__tr("Font")}
              <select value={tsFont} onChange={(e) => setTsFont(e.target.value as 'sans' | 'mono' | 'serif')}>
                <option value="sans">{__tr("Sans")}</option><option value="mono">{__tr("Technical Mono")}</option><option value="serif">{__tr("Serif")}</option>
              </select>
            </label>
            <label>{__tr("Width Factor")}<NumberInput step={0.05} value={tsWf} onChange={(e) => setTsWf(Number(e.target.value) || 1)} /></label>
            <label>{__tr("Oblique (°)")}<NumberInput angle value={tsObl} onChange={(e) => setTsObl(Number(e.target.value) || 0)} /></label>
            <div className="span-2 mini-row" style={{ gap: 12 }}>
              <label className="check-label"><input type="checkbox" checked={tsBold} onChange={(e) => setTsBold(e.target.checked)} />{__tr("Bold")}</label>
              <label className="check-label"><input type="checkbox" checked={tsItalic} onChange={(e) => setTsItalic(e.target.checked)} />{__tr("Italic")}</label>
            </div>
            <label className="span-2">{__tr("Single-line stroke font (for engraving / STROKEFONT)")}
              <select value={tsStroke} onChange={(e) => setTsStroke(e.target.value as NonNullable<TextStyle['strokeFont']>)}>
                <option value="none">{__tr("None (normal font)")}</option>
                <option value="simplex">{__tr("Simplex")}</option>
                <option value="romans">{__tr("RomanS")}</option>
                <option value="iso">ISO</option>
                <option value="gothic">{__tr("Gothic")}</option>
              </select>
            </label>
            <button
              type="button"
              className="btn-primary span-2"
              onClick={() => {
                const tsDraft = { fontFamily: tsFont, widthFactor: tsWf, obliqueDeg: tsObl, strokeFont: tsStroke, bold: tsBold, italic: tsItalic };
                const st = buildEditedTextStyle(doc, tsBase, tsName, tsDraft);
                loadTextStyleIntoForm(st);
                onCommitDoc((d) => applyTextStyleToDoc(d, buildEditedTextStyle(d, tsBase, tsName, tsDraft), true), true);
                onLog([historyLine('STYLE: Saved & activated Text Style "{style}".', { style: st.name })]);
              }}
            >
              {__tr("Save & Set Current Text Style")}
            </button>
            <div className="span-2">
              {textStyles.map((s) => (
                <div key={s.name} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ textAlign: 'left', flex: 1, background: 'transparent', border: 'none', padding: 0, color: 'inherit', cursor: 'pointer', fontSize: 12 }}
                    title={__tr("Load this style's parameters into the form above")}
                    onClick={() => loadTextStyleIntoForm(s)}
                  >
                    <strong>{s.name}</strong> ({s.fontFamily}, W={s.widthFactor}{__tr(", Obl=")}{s.obliqueDeg}°{s.bold ? ', B' : ''}{s.italic ? ', I' : ''}{s.strokeFont && s.strokeFont !== 'none' ? `, stroke ${s.strokeFont}` : ''})
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ flex: '0 0 auto', marginLeft: 'auto', marginRight: 4 }}
                    disabled={textTargets.length === 0}
                    title={`Give ${scopeWord} existing text (${textTargets.length}) this style`}
                    onClick={() => {
                      const ids = new Set(textTargets.map((e) => e.id));
                      onCommitDoc((d) => ({
                        ...d,
                        entities: d.entities.map((e) =>
                          ids.has(e.id) && (e.type === 'text' || e.type === 'mtext' || e.type === 'leader')
                            ? {
                                ...e,
                                styleName: s.name,
                                fontFamily: s.fontFamily,
                                bold: Boolean(s.bold),
                                italic: Boolean(s.italic),
                                annotative: s.annotative ? true : undefined,
                                ...(e.type === 'text' || e.type === 'leader' ? { widthFactor: s.widthFactor, obliqueDeg: s.obliqueDeg } : {}),
                              }
                            : e,
                        ),
                      }), true);
                      onLog([historyLineCount(ids.size, 'STYLE: Applied "{style}" to 1 existing text object.', 'STYLE: Applied "{style}" to {count} existing text objects.', { style: s.name })]);
                      setApplyMsg(`Applied "${s.name}" to ${ids.size} text object(s). Ctrl+Z undoes it.`);
                    }}
                  >
                    {scopeLabel(textTargets.length)}
                  </button>
                  <button
                    type="button"
                    className={`mini-btn ${doc.currentTextStyle === s.name ? 'accent' : ''}`}
                    style={{ flex: '0 0 auto' }}
                    onClick={() => {
                      loadTextStyleIntoForm(s);
                      onCommitDoc((d) => ({ ...d, currentTextStyle: s.name }), false);
                    }}
                  >
                    {doc.currentTextStyle === s.name ? 'Active' : 'Use'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'dim' && (
          <div className="grid-2">
            <p className="prop-hint span-2">{__tr("Set the current style for new dimensions. Select dimensions to change their existing style.")}</p>
            <button type="button" className="btn-secondary span-2" onClick={() => {
              const blocked = placementBlockedReason(doc);
              if (blocked) {
                setApplyMsg(blocked);
                return;
              }
              const { nextState } = createVerbFirstPickState('DIMSTYLE', 'the dimensions to restyle');
              if (!nextState || !onStartCommandState) return;
              onClose();
              onStartCommandState(nextState);
            }}>
              {__tr("Select Dimensions on Canvas →")}
            </button>
            <label>{__tr("Style Name")}<input type="text" value={dsName} onChange={(e) => setDsName(e.target.value)} /></label>
            <label>{__tr("Tick Style")}
              <select value={dsTick} onChange={(e) => setDsTick(e.target.value as DimStyle['tickStyle'])}>
                <option value="arrow">{__tr("Closed Arrow")}</option>
                <option value="archtick">{__tr("Architectural Tick")}</option>
                <option value="dot">{__tr("Dot")}</option>
              </select>
            </label>
            <label>{__tr("Text Height")}<NumberInput min={0.001} step="any" value={dsTextH} onChange={(e) => { const v = Number(e.target.value); setDsTextH(Number.isFinite(v) && v > 0 ? Math.max(0.001, Math.min(1e9, v)) : dsBase.textHeight); }} /></label>
            <label>{__tr("Arrow Size")}<NumberInput min={0} step="any" value={dsArrow} onChange={(e) => { const v = Number(e.target.value); setDsArrow(Number.isFinite(v) && v >= 0 ? Math.min(1e9, v) : dsBase.arrowSize); }} /></label>
            <label>{__tr("Precision")}<NumberInput min={0} max={8} value={dsPrec} onChange={(e) => { const v = Number(e.target.value); setDsPrec(Number.isFinite(v) ? Math.max(0, Math.min(8, Math.round(v))) : 0); }} /></label>
            <label>{__tr("Tolerance Mode")}
              <select value={dsTolMode} onChange={(e) => setDsTolMode(e.target.value as NonNullable<DimStyle['toleranceMode']>)}>
                <option value="none">{__tr("None")}</option>
                <option value="symmetrical">{__tr("Symmetrical (±)")}</option>
                <option value="deviation">{__tr("Deviation (+ / -)")}</option>
                <option value="limits">{__tr("Limits (Max / Min)")}</option>
              </select>
            </label>
            {dsTolMode !== 'none' && (
              <>
                <label>{__tr("Upper Tol")}<NumberInput step={0.01} value={dsTolUp} onChange={(e) => setDsTolUp(Number(e.target.value) || 0)} /></label>
                <label>{__tr("Lower Tol")}<NumberInput step={0.01} value={dsTolLo} onChange={(e) => setDsTolLo(Number(e.target.value) || 0)} /></label>
                <p className="prop-hint span-2">{dsTolMode === 'limits'
                  ? 'Both limits use the same rounded measurement, retaining a second decimal when needed. Extra digits preserve the entered tolerances.'
                  : 'Tolerances use Precision, with extra digits when needed to show the entered tolerances accurately.'}</p>
              </>
            )}
            <label className="check-inline span-2">
              <input type="checkbox" checked={dsAlt} onChange={(e) => setDsAlt(e.target.checked)} />
              {__tr("Show Alternate Units [in]")}
            </label>
            <button type="button" className="mini-btn span-2" data-testid="dimstyle-save-only" onClick={() => saveDimStyle(false)}>
              {__tr("Save without activating")}
            </button>
            <button type="button" className="btn-primary span-2" onClick={() => saveDimStyle(true)}>
              {__tr("Save & Set Current DimStyle")}
            </button>
            <div className="span-2">
              {dimStyles.map((ds: DimStyle) => (
                <div key={ds.name} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ textAlign: 'left', flex: 1, background: 'transparent', border: 'none', padding: 0, color: 'inherit', cursor: 'pointer', fontSize: 12 }}
                    title={__tr("Load this style's parameters into the form above")}
                    onClick={() => loadDimStyleIntoForm(ds)}
                  >
                    <strong>{ds.name}</strong> · H={ds.textHeight} · {ds.tickStyle} {__tr("· Prec=")}{ds.precision}{ds.toleranceMode && ds.toleranceMode !== 'none' ? ` · ${ds.toleranceMode}` : ''}
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ flex: '0 0 auto', marginLeft: 'auto', marginRight: 4 }}
                    disabled={dimTargets.length === 0}
                    title={__tr("Give only the selected dimensions this style")}
                    onClick={() => {
                      const ids = new Set(dimTargets.map((e) => e.id));
                      onCommitDoc((d) => ({
                        ...(d.dimStyles?.some((x) => x.name === ds.name) ? d : upsertDimStyle(d, ds, false)),
                        entities: d.entities.map((e) => (ids.has(e.id) && e.type === 'dimension' ? { ...e, styleName: ds.name } : e)),
                      }), true);
                      onLog([historyLineCount(ids.size, 'DIMSTYLE: Applied "{style}" to 1 existing dimension.', 'DIMSTYLE: Applied "{style}" to {count} existing dimensions.', { style: ds.name })]);
                      onClose();
                    }}
                  >
                    {dimTargets.length ? `Apply to ${dimTargets.length} selected` : 'Apply to selection'}
                  </button>
                  <button
                    type="button"
                    className={`mini-btn ${doc.dimStyle.name === ds.name ? 'accent' : ''}`}
                    style={{ flex: '0 0 auto' }}
                    onClick={() => {
                      loadDimStyleIntoForm(ds);
                      onCommitDoc((d) => setCurrentDimStyle(d, findDimStyleByName(d, ds.name) ?? ds), true);
                      onLog([historyLine('DIMSTYLE: Active dimension style set to "{style}".', { style: ds.name })]);
                    }}
                  >
                    {doc.dimStyle.name === ds.name ? 'Active' : 'Set Current'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'layerState' && (
          <div>
            <p className="prop-hint" style={{ marginTop: 0, marginBottom: 10 }}>
              {tr(
                'A layer state is a snapshot of which layers are on, off, frozen or locked. Save one, change layers, then click Restore to get the snapshot back.',
                'En lagtilstand er et øjebliksbillede af, hvilke lag der er tændt, slukket, frosset eller låst. Gem en, ændr lagene, og klik Gendan for at få øjebliksbilledet tilbage.',
              )}
            </p>
            <div style={{ display: 'flex', gap: 6, marginBottom: 8, alignItems: 'center' }}>
              <input type="text" style={{ flex: 1, minWidth: 0 }} value={lsName} onChange={(e) => setLsName(e.target.value)} placeholder={tr('Layer state name…', 'Navn på lagtilstand…')} />
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  onCommitDoc((d) => saveLayerState(d, lsName.trim() || 'State'), true);
                  setLsName(`State_${layerStates.length + 2}`);
                  onLog([historyLine('LAYERSTATE: Saved snapshot "{name}".', { name: lsName })]);
                }}
              >
                {tr('+ Save snapshot', '+ Gem øjebliksbillede')}
              </button>
            </div>
            {layerStates.length === 0 ? (
              <p className="prop-hint">{tr('No saved layer states yet.', 'Ingen gemte lagtilstande endnu.')}</p>
            ) : (
              layerStates.map((ls) => (
                <div key={ls.id} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span><strong>{ls.name}</strong> ({ls.layers.length} {tr('layers', 'lag')})</span>
                  <button
                    type="button"
                    className="mini-btn accent"
                    style={{ flex: '0 0 auto' }}
                    onClick={() => {
                      onCommitDoc((d) => restoreLayerState(d, ls.id), true);
                      onLog([historyLine('LAYERSTATE: Restored "{name}".', { name: ls.name })]);
                    }}
                  >
                    {tr('Restore', 'Gendan')}
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'ctb' && (
          <div className="grid-2">
            <PlotStyleHelpRow
              uiLang={uiLang}
              isStbMode={isStbMode}
              layers={doc.layers}
              srcColor={isStbMode ? null : ctbSrc}
              outColor={isStbMode ? stbOut : ctbOut}
              onSrcColor={setCtbSrc}
              onOutColor={isStbMode ? setStbOut : setCtbOut}
            />
            {isStbMode ? (
              <>
                <label>{tr('Style name', 'Stilnavn')}<input type="text" value={stbName} onChange={(e) => setStbName(e.target.value)} /></label>
                <label>{tr('Pen width on paper (mm)', 'Pennetykkelse på papir (mm)')}<NumberInput step={0.05} value={stbLw} onChange={(e) => setStbLw(Number(e.target.value) || 0.25)} /></label>
                <label>{tr('Ink strength (%)', 'Farvestyrke (%)')}<NumberInput min={0} max={100} step={5} value={stbScreen} onChange={(e) => setStbScreen(Math.max(0, Math.min(100, Number(e.target.value))))} /></label>
                <label className="check-inline span-2">
                  <input type="checkbox" checked={stbGrayscale} onChange={(e) => setStbGrayscale(e.target.checked)} />
                  {tr('Convert to grayscale', 'Konvertér til gråtoner')}
                </label>
                <button
                  type="button"
                  className="btn-primary span-2"
                  onClick={() => {
                    const cleanName = stbName.trim() || `Style_${stbTable.length + 1}`;
                    const entry = {
                      name: cleanName,
                      outputColor: stbOut,
                      lineweightMm: stbLw,
                      screening: stbScreen,
                      grayscale: stbGrayscale,
                    };
                    onCommitDoc(
                      (d) => ({
                        ...d,
                        plotStyleMode: 'stb',
                        stbTable: [...(d.stbTable ?? []).filter((x) => x.name.toLowerCase() !== cleanName.toLowerCase()), entry],
                      }),
                      true,
                    );
                    onLog([historyLine('STB: Saved named plot style "{name}" ({color}, {lw} mm, {screen}% screen).', { name: cleanName, color: stbOut, lw: stbLw, screen: stbScreen })]);
                  }}
                >
                  {tr('+ Add / update named style (.STB)', '+ Tilføj/opdatér navngiven stil (.STB)')}
                </button>
              </>
            ) : (
              <>
                <label>{tr('Pen width on paper (mm)', 'Pennetykkelse på papir (mm)')}<NumberInput step={0.05} value={ctbLw} onChange={(e) => setCtbLw(Number(e.target.value) || 0.25)} /></label>
                <label>{tr('Ink strength (%)', 'Farvestyrke (%)')}<NumberInput min={0} max={100} step={5} value={ctbScreen} onChange={(e) => setCtbScreen(Math.max(0, Math.min(100, Number(e.target.value))))} /></label>
                <button
                  type="button"
                  className="btn-primary span-2"
                  onClick={() => {
                    const entry: PlotStyleEntry = { sourceColor: ctbSrc, outputColor: ctbOut, lineweightMm: ctbLw, screening: ctbScreen };
                    onCommitDoc((d) => ({ ...d, ctbTable: [...(d.ctbTable ?? []).filter((e) => e.sourceColor !== ctbSrc), entry] }), true);
                    onLog([historyLine('CTB: Mapped {from} -> {to} ({lw} mm, {screen}% screen).', { from: ctbSrc, to: ctbOut, lw: ctbLw, screen: ctbScreen })]);
                  }}
                >
                  {tr('+ Add pen rule (.CTB)', '+ Tilføj penneregel (.CTB)')}
                </button>
              </>
            )}
            <div className="span-2" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <label className="mini-btn" style={{ cursor: 'pointer', flex: '0 0 auto' }}>
                {tr('Import .CTB / .STB', 'Importér .CTB / .STB')}
                <input
                  type="file"
                  accept=".ctb,.stb"
                  style={{ display: 'none' }}
                  onChange={async (ev) => {
                    const inputEl = ev.target;
                    const f = inputEl.files?.[0];
                    if (!f) return;
                    try {
                      const bytes = new Uint8Array(await f.arrayBuffer());
                      const parsed = parseAutoCadPlotStyleFile(bytes, f.name);
                      if (parsed.warnings.length > 0) {
                        onLog(parsed.warnings.map((w) => historyLine('PLOTSTYLE warning: {warning}', { warning: w })));
                      }
                      if (parsed.kind === 'stb') {
                        if (parsed.stbTable.length === 0) return;
                        onCommitDoc(
                          (d) => ({
                            ...d,
                            plotStyleMode: 'stb',
                            stbTable: parsed.stbTable,
                            activePlotStyleTableName: f.name,
                          }),
                          true,
                        );
                        onLog([historyLineCount(parsed.stbTable.length, 'PLOTSTYLE: Imported 1 named STB style from "{file}".', 'PLOTSTYLE: Imported {count} named STB styles from "{file}".', { file: f.name })]);
                      } else {
                        if (parsed.ctbTable.length === 0) return;
                        onCommitDoc(
                          (d) => ({
                            ...d,
                            plotStyleMode: 'ctb',
                            ctbTable: parsed.ctbTable,
                            activePlotStyleTableName: f.name,
                          }),
                          true,
                        );
                        onLog([historyLineCount(parsed.ctbTable.length, 'PLOTSTYLE: Imported 1 CTB pen rule from "{file}".', 'PLOTSTYLE: Imported {count} CTB pen rules from "{file}".', { file: f.name })]);
                      }
                    } catch (err) {
                      onLog([historyLine('PLOTSTYLE import failed: {error}', { error: err instanceof Error ? err.message : String(err) })]);
                    } finally {
                      inputEl.value = '';
                    }
                  }}
                />
              </label>
              <button
                type="button"
                className="mini-btn"
                style={{ flex: '0 0 auto' }}
                onClick={() => {
                  const bytes = serializeCtbFile(ctbTable);
                  onDownloadBlob?.(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }), `${doc.name.replace(/\W+/g, '_')}.ctb`);
                  onLog(['PLOTSTYLE: Exported standard .ctb binary plot style table.']);
                }}
              >
                {tr('Export .CTB', 'Eksportér .CTB')}
              </button>
              <button
                type="button"
                className="mini-btn"
                style={{ flex: '0 0 auto' }}
                onClick={() => {
                  const bytes = serializeStbFile(stbTable);
                  onDownloadBlob?.(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }), `${doc.name.replace(/\W+/g, '_')}.stb`);
                  onLog(['PLOTSTYLE: Exported standard .stb named plot style table.']);
                }}
              >
                {tr('Export .STB', 'Eksportér .STB')}
              </button>
              <span role="radiogroup" aria-label={tr('Pen table type', 'Type pennetabel')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: '0 0 auto' }}>
                <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{tr('Pen table type:', 'Type pennetabel:')}</span>
                {(['ctb', 'stb'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={(doc.plotStyleMode ?? 'ctb') === mode}
                    className={`mini-btn ${(doc.plotStyleMode ?? 'ctb') === mode ? 'accent' : ''}`}
                    style={{ flex: '0 0 auto' }}
                    onClick={() => {
                      if ((doc.plotStyleMode ?? 'ctb') === mode) return;
                      onCommitDoc(
                        (d) => ({
                          ...d,
                          plotStyleMode: mode,
                          stbTable:
                            mode === 'stb' && (!d.stbTable || d.stbTable.length === 0)
                              ? [{ name: 'Normal', outputColor: 'OBJECT', lineweightMm: -1, screening: 100 }]
                              : d.stbTable,
                        }),
                        true,
                      );
                      onLog([historyLine('PLOTSTYLE: Switched active plot style mode to {mode}.', { mode: mode.toUpperCase() })]);
                    }}
                  >
                    {mode === 'ctb' ? tr('CTB · by colour', 'CTB · efter farve') : tr('STB · named styles', 'STB · navngivne stile')}
                  </button>
                ))}
              </span>
            </div>
            <div className="span-2">
              {isStbMode ? (
                stbTable.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{__tr("No named .STB styles yet. Add one above or import a .stb file.")}</div>
                ) : (
                  stbTable.map((st) => (
                    <div key={st.name} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <span><strong>{st.name}</strong> → {st.outputColor} ({st.lineweightMm < 0 ? 'ByObject' : `${st.lineweightMm} mm`} · {st.screening}%{st.grayscale ? ' · Gray' : ''})</span>
                      <button
                        type="button"
                        className="mini-btn"
                        style={{ flex: '0 0 auto' }}
                        onClick={() => onCommitDoc((d) => ({ ...d, stbTable: (d.stbTable ?? []).filter((x) => x.name !== st.name) }), true)}
                      >
                        ×
                      </button>
                    </div>
                  ))
                )
              ) : (
                ctbTable.map((e) => (
                  <div key={e.sourceColor} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span>{e.sourceColor} → {e.outputColor} ({e.lineweightMm < 0 ? 'ByObject' : `${e.lineweightMm} mm`} · {e.screening}%)</span>
                    <button
                      type="button"
                      className="mini-btn"
                      style={{ flex: '0 0 auto' }}
                      onClick={() => onCommitDoc((d) => ({ ...d, ctbTable: (d.ctbTable ?? []).filter((x) => x.sourceColor !== e.sourceColor) }), true)}
                    >
                      ×
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
      <div className="modal-footer">
        {plotReturnSource !== null && onReturnToPlot ? (
          <>
            <button type="button" className="btn-secondary" onClick={onClose}>{tr('Close', 'Luk')}</button>
            <button
              type="button"
              className="btn-primary"
              data-testid="plotstyle-back-to-plot"
              onClick={() => onReturnToPlot(plotReturnSource)}
            >
              {__tr('‹ Back to PDF dialog')}
            </button>
          </>
        ) : (
          <button type="button" className="btn-primary" onClick={onClose}>{tr('Close', 'Luk')}</button>
        )}
      </div>
    </>
  );
};

const XrefModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog, onAttachXrefFile, onReloadXrefFile, onReloadAllXrefs, onStartCommandState, onSelectIds, onZoomWindow, onUxOverlayChange }) => {
  const { tr, lang } = useUiI18n();
  // xref-lag-i-laglisten-01: one row per Xref, however often it is inserted (facit: the same file attached twice,
  // COPY and ARRAY are insertions of one Xref). Reload, Unload, Bind and Detach act on every insertion.
  const groups = xrefLayerGroups(doc);
  const byId = new Map(doc.entities.filter((e): e is XrefEntity => e.type === 'xref').map((e) => [e.id, e]));
  useEffect(() => () => onUxOverlayChange?.(null), [onUxOverlayChange]);
  return (
    <>
      <div className="modal-header">
        <h3>{tr("External References Manager (XREF)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <button type="button" className="btn-primary" onClick={() => { onClose(); onAttachXrefFile(); }}>
            {tr("+ Attach Drawing as Xref (XATTACH)…")}
          </button>
          {groups.length > 0 && onReloadAllXrefs && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="xref-reload-all-btn"
              title={tr("Choose the updated files (several at once): each one reloads the Xref of that file name")}
              onClick={() => { onClose(); onReloadAllXrefs(); }}
            >
              {tr("Reload All…")}
            </button>
          )}
        </div>
        {groups.length === 0 ? (
          <p className="prop-hint">{tr("No External References attached yet.")}</p>
        ) : (
          groups.map((g) => {
            const xr = byId.get(g.ids[0]);
            if (!xr) return null;
            const ids = new Set(g.ids);
            const insertions = g.ids.length;
            return (
              <div
                key={g.name}
                className="layer-card xref-manager-row"
                data-testid="xref-manager-row"
                data-xref={g.name}
                onMouseEnter={() => onUxOverlayChange?.({ highlightIds: ids })}
                onMouseLeave={() => onUxOverlayChange?.(null)}
              >
                <div>
                  <strong>{g.name}</strong> ({xr.entities.length} {tr("objects)")}
                  <div style={{ fontSize: 10, color: 'var(--text-dim)' }}>
                    {g.fileName} · {g.loaded ? tr('Loaded') : tr('Unloaded')}
                    {insertions > 1 ? ` · ${trFmt('{count} insertions', { count: insertions }, lang)}` : ''}
                  </div>
                </div>
                <div className="xref-manager-actions">
                  <button
                    type="button"
                    className="mini-btn"
                    data-testid="xref-locate-btn"
                    title={tr("Select and zoom to this Xref on the canvas")}
                    onClick={() => {
                      onSelectIds(new Set(ids));
                      onUxOverlayChange?.({ highlightIds: ids });
                      let bb: ReturnType<typeof entityBBox> | null = null;
                      for (const id of g.ids) {
                        const e = byId.get(id);
                        const b = e ? entityBBox(e, doc) : null;
                        if (!b) continue;
                        bb = bb ? { minX: Math.min(bb.minX, b.minX), minY: Math.min(bb.minY, b.minY), maxX: Math.max(bb.maxX, b.maxX), maxY: Math.max(bb.maxY, b.maxY) } : b;
                      }
                      if (bb && onZoomWindow) {
                        const pad = Math.max((bb.maxX - bb.minX) * 0.2, (bb.maxY - bb.minY) * 0.2, 10);
                        onZoomWindow({ x: bb.minX - pad, y: bb.minY - pad }, { x: bb.maxX + pad, y: bb.maxY + pad });
                      }
                    }}
                  >
                    {tr("⌖ Locate")}
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => {
                      if (onReloadXrefFile) {
                        onClose();
                        onReloadXrefFile(xr.id);
                      }
                    }}
                    title={tr("Re-read updated file from disk")}
                  >
                    {tr("Reload File")}
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    data-testid="xref-unload-btn"
                    onClick={() => onCommitDoc((d) => setXrefGroupLoaded(d, xr.id, !g.loaded), true)}
                  >
                    {g.loaded ? tr('Unload') : tr('Show')}
                  </button>
                  {onStartCommandState && (
                    <button
                      type="button"
                      className="mini-btn"
                      title={insertions > 1
                        ? tr("Crop one insertion of the Xref: click it, then drag a rectangle (XCLIP)")
                        : tr("Crop the Xref to a rectangle you drag on the canvas (XCLIP)")}
                      onClick={() => {
                        if (insertions > 1) {
                          onSelectIds(new Set());
                          onStartCommandState(createClipPickState());
                        } else {
                          onSelectIds(new Set([xr.id]));
                          onStartCommandState(createClipState('XCLIP', xr.id, xr));
                        }
                        onClose();
                      }}
                    >
                      {xr.clipPolygon && insertions === 1 ? tr('Re-clip') : tr('Clip')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="mini-btn accent"
                    title={tr("Make it a normal block in this drawing and merge its layers into yours (XBIND › Insert)")}
                    onClick={() => {
                      const conflictLines = xbindViewportConflictLines(doc, xr.id, 'insert');
                      onCommitDoc((d) => bindXrefGroup(d, xr.id, 'insert'), true);
                      onLog([historyLine('XBIND: Inserted Xref "{name}" as a block, layers merged (clipping kept).', { name: xr.name }), ...conflictLines, ...xbindWithoutLayersLines(xr)]);
                    }}
                  >
                    {tr("Insert")}
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    title={`Make it a block but keep its layers apart as "${xr.name}$0$LAYER" (XBIND › Bind)`}
                    onClick={() => {
                      const conflictLines = xbindViewportConflictLines(doc, xr.id, 'bind');
                      onCommitDoc((d) => bindXrefGroup(d, xr.id, 'bind'), true);
                      onLog([historyLine('XBIND: Bound Xref "{name}" as a block, layers kept as "{name}$0$<layer>" (clipping kept).', { name: xr.name }), ...conflictLines, ...xbindWithoutLayersLines(xr)]);
                    }}
                  >
                    {tr("Bind")}
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => onCommitDoc((d) => detachXrefGroup(d, xr.id), true)}
                  >
                    {tr("Detach")}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Close")}</button>
      </div>
    </>
  );
};

// LAYOUT / PAGESETUP / MVIEW / PUBLISH live in ./SheetsDialog (sheets_publish_packaging preview group).

const SpellModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog }) => {
  const { tr } = useUiI18n();
  const [ignored, setIgnored] = useState<string[]>([]);
  const [englishDict, setEnglishDict] = useState<EnglishSpellDictionary | null>(() => getLoadedEnglishSpellDictionary());
  const [loadingDict, setLoadingDict] = useState<boolean>(() => !getLoadedEnglishSpellDictionary());

  useEffect(() => {
    const existing = getLoadedEnglishSpellDictionary();
    if (existing) {
      setEnglishDict(existing);
      setLoadingDict(false);
      return;
    }
    let cancelled = false;
    void loadEnglishSpellDictionary().then((dict) => {
      if (cancelled) return;
      if (dict) setEnglishDict(dict);
      setLoadingDict(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const report = useMemo(() => {
    if (loadingDict) {
      return {
        issues: [] as ReturnType<typeof spellCheckDocument>,
        skippedNonEnglishCount: 0,
        skippedLanguages: [] as string[],
        checkedTextCount: 0,
        lockedIssueCount: 0,
      };
    }
    return spellCheckDocumentReport(doc, ignored, englishDict);
  }, [doc, ignored, englishDict, loadingDict]);

  const issues = useMemo(() => {
    const groups = new Map<string, ReturnType<typeof spellCheckDocument>>();
    for (const issue of report.issues) {
      const key = issue.word.toLowerCase().replace(/’/g, "'");
      const group = groups.get(key);
      if (group) group.push(issue);
      else groups.set(key, [issue]);
    }
    return [...groups.values()];
  }, [report.issues]);

  const replaceWord = (group: ReturnType<typeof spellCheckDocument>, fixed: string) => {
    const spellCmd = 'SPELL';
    const targetIds = new Set(group.map((issue) => issue.entityId));
    const lockSplit = splitLocked(doc, targetIds);
    if (lockSplit.editable.length === 0) {
      const refusal = lockedRefusalLine(spellCmd, lockSplit);
      onLog([refusal]);
      return;
    }
    let changedCount = lockSplit.editable.length;
    let skippedCount = lockSplit.locked.length;
    onCommitDoc(
      (d) => {
        const res = applySpellWordReplacement(d, group, fixed);
        changedCount = res.changedIds.length;
        skippedCount = res.skippedLockedIds.length;
        return res.doc;
      },
      true,
    );
    const logs = [historyLineCount(changedCount, 'SPELL: Replaced "{word}" with "{fixed}" in 1 object.', 'SPELL: Replaced "{word}" with "{fixed}" in {count} objects.', { word: group[0].word, fixed })];
    if (skippedCount > 0) {
      const skipped = lockedSkippedLine(spellCmd, skippedCount);
      logs.push(skipped);
    }
    onLog(logs);
  };

  return (
    <>
      <div className="modal-header">
        <h3>{tr("Drawing Spell Checker (SPELL)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body">
        <p className="prop-hint">{tr("Checks drawing annotations. Table cells and generated fields are skipped.")}</p>
        {issues.length === 0 ? (
          <p className="prop-hint" style={{ color: 'var(--green)' }}>{tr("✓ No spelling issues found across the drawing.")}</p>
        ) : (
          <div style={{ maxHeight: 240, overflowY: 'auto' }}>
            {issues.map((group) => {
              const [iss] = group;
              return (
                <div key={iss.word} className="layer-card" style={{ marginBottom: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <div><strong>{iss.word}</strong> <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>{group.length > 1 ? `· ${group.length} occurrences` : `in "${iss.context}"`}</span></div>
                    <button
                      type="button"
                      className="mini-btn"
                      style={{ flex: '0 0 auto' }}
                      onClick={() => setIgnored((prev) => [...prev, iss.word])}
                      title={`Skip every "${iss.word}" in this drawing until you close the checker (any upper/lower case)`}
                    >
                      {tr("Ignore all “")}{iss.word}”
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                    {iss.suggestions.map((s) => (
                      <button key={s} type="button" className="mini-btn accent" style={{ flex: '0 0 auto' }} onClick={() => replaceWord(group, s)} title={`Replace all ${group.length} occurrence(s)`}>
                        → {s}
                      </button>
                    ))}
                    <form
                      style={{ display: 'flex', gap: 4 }}
                      onSubmit={(e) => {
                        e.preventDefault();
                        const v = (new FormData(e.currentTarget).get('fix') as string | null)?.trim();
                        if (v) replaceWord(group, v);
                      }}
                    >
                      <input
                        name="fix"
                        type="text"
                        aria-label={`Correct "${iss.word}"`}
                        placeholder={iss.suggestions.length === 0 ? 'No suggestion — type the fix' : 'or type the fix'}
                        style={{ width: 150, padding: '2px 5px', fontSize: 11 }}
                      />
                      <button type="submit" className="mini-btn" style={{ flex: '0 0 auto' }}>{tr('Fix')}</button>
                    </form>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-primary" onClick={onClose}>{tr("Close")}</button>
      </div>
    </>
  );
};

const AliasesModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog, onDownloadBlob, userAliases, userAliasesActive, onSetUserAliases, lispCommands }) => (
  <AliasEditor
    doc={doc}
    userAliases={userAliases ?? {}}
    userAliasesActive={userAliasesActive !== false}
    onSetUserAliases={onSetUserAliases ?? (() => undefined)}
    lispCommands={lispCommands ?? {}}
    onCommitDoc={onCommitDoc}
    onLog={onLog}
    onDownloadBlob={onDownloadBlob}
    onClose={onClose}
  />
);

const FieldModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog, onStartPlaceEntities }) => {
  const { tr } = useUiI18n();
  const draft = useDialogDraft<{ tpl: string; h: number }>('FIELD');
  const [placeBlock, setPlaceBlock] = useState('');
  const [tpl, setTpl] = useState(draft.tpl ?? DEFAULT_FIELD_EXPR);
  const [h, setH] = usePanelState(draft.h ?? (doc.settings.textHeight || 12));
  const exprInputRef = useRef<HTMLInputElement>(null);
  const untouchedDefaultRef = useRef(draft.tpl === undefined);
  const selRef = useRef<{ start: number; end: number }>({ start: tpl.length, end: tpl.length });
  const syncSelection = (el: HTMLInputElement | null) => {
    if (!el) return;
    const len = el.value.length;
    selRef.current = { start: el.selectionStart ?? len, end: el.selectionEnd ?? len };
  };
  const handleShortcutInsert = (token: string, defaultExpr: string) => {
    const el = exprInputRef.current;
    const start = el?.selectionStart ?? selRef.current.start;
    const end = el?.selectionEnd ?? selRef.current.end;
    const next = insertFieldAtCursor(tpl, start, end, token, defaultExpr, untouchedDefaultRef.current);
    untouchedDefaultRef.current = false;
    selRef.current = { start: next.cursor, end: next.cursor };
    setTpl(next.value);
    requestAnimationFrame(() => {
      const inp = exprInputRef.current;
      if (!inp) return;
      inp.focus();
      inp.setSelectionRange(next.cursor, next.cursor);
    });
  };
  const px = Math.round(doc.camera.x);
  const py = Math.round(doc.camera.y);
  const preview = evaluateFieldText(tpl, doc);

  return (
    <>
      <div className="modal-header">
        <h3>{tr("Insert Dynamic CAD Field (FIELD)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body grid-2">
        <div className="span-2 mini-row" style={{ flexWrap: 'wrap' }}>
          {FIELD_SHORTCUTS.map(({ label: lbl, token, defaultExpr }) => (
            <button
              key={lbl}
              type="button"
              className="mini-btn"
              style={{ flex: '1 0 auto', whiteSpace: 'nowrap' }}
              title={tr("Insert at cursor")}
              onClick={() => handleShortcutInsert(token, defaultExpr === token
                ? token
                : tr(lbl === 'Object Count' ? 'Objects' : lbl) + ': ' + token)}
            >
              {lbl === 'Sheet name' ? tr('Sheet name', 'field') : tr(lbl === 'Filename' ? 'File name' : lbl)}
            </button>
          ))}
        </div>
        <label className="span-2">
          {tr("Field Expression")}
          <input
            ref={exprInputRef}
            type="text"
            value={tpl}
            onChange={(e) => {
              untouchedDefaultRef.current = false;
              setTpl(e.target.value);
              syncSelection(e.currentTarget);
            }}
            onClick={(e) => {
              untouchedDefaultRef.current = false;
              syncSelection(e.currentTarget);
            }}
            onKeyUp={(e) => {
              untouchedDefaultRef.current = false;
              syncSelection(e.currentTarget);
            }}
            onSelect={(e) => syncSelection(e.currentTarget)}
            onBlur={(e) => syncSelection(e.currentTarget)}
          />
        </label>
        <label>{tr("Text Height")}<NumberInput min={0.001} step="any" value={h} onChange={(e) => setH(Number(e.target.value) || doc.settings.textHeight || 0.125)} /></label>
        <div className="prop-kv" style={{ alignSelf: 'end', gap: 8, padding: '6px 8px', background: 'var(--bg-chrome)', border: '1px solid var(--border)', borderRadius: 4 }}>
          <span>{tr("Live Value")}</span>
          <strong style={{ color: 'var(--green)' }}>{preview}</strong>
        </div>
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            onCommitDoc((d) => refreshDocumentFields(d), true);
            onLog(['FIELD: Refreshed all dynamic fields in drawing.']);
          }}
        >
          {tr("Refresh All Fields")}
        </button>
        {placeBlock && (
          <p className="prop-hint" role="alert" style={{ margin: 0, color: 'var(--red, #ef4444)' }}>
            {placeBlock}
          </p>
        )}
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            // Placement needs the Model tab and no TRACE overlay: say so here and keep the dialog open.
            const blocked = placementBlockedReason(doc);
            if (blocked) {
              // Keep the values for when the dialog is opened again from the Model tab.
              stashDialogDraft('FIELD', { tpl, h });
              setPlaceBlock(blocked);
              return;
            }
            const activeStyle = doc.currentTextStyle
              ? doc.textStyles?.find((s) => s.name === doc.currentTextStyle)
              : undefined;
            const ent: CadEntity = {
              ...makeBaseProps(doc),
              layer: annotationLayerFor(doc, 'text'),
              type: 'text',
              position: { x: px, y: py },
              text: preview,
              fieldExpr: tpl,
              height: h,
              rotation: 0,
              align: 'left',
              ...(doc.currentTextStyle ? { styleName: doc.currentTextStyle } : {}),
              ...(activeStyle?.fontFamily ? { fontFamily: activeStyle.fontFamily } : {}),
              ...(activeStyle?.widthFactor ? { widthFactor: activeStyle.widthFactor } : {}),
              ...(activeStyle?.obliqueDeg && Math.abs(activeStyle.obliqueDeg) > 1e-4
                ? { obliqueDeg: activeStyle.obliqueDeg }
                : {}),
              ...(activeStyle?.bold ? { bold: true } : {}),
              ...(activeStyle?.italic ? { italic: true } : {}),
              ...(activeStyle?.annotative ? { annotative: true } : {}),
            };
            if (onStartPlaceEntities) {
              stashDialogDraft('FIELD', { tpl, h });
              onStartPlaceEntities({
                label: 'FIELD',
                entities: [ent],
                anchor: { x: px, y: py },
                noun: `field "${preview}"`,
                returnTo: { dialog: 'field', draftKey: 'FIELD' },
              });
              onClose();
              return;
            }
            onCommitDoc((d) => ({ ...d, entities: [...d.entities, ent] }), true);
            onLog([historyLine('FIELD: Placed dynamic field "{field}" at the view centre.', { field: preview })]);
            onClose();
          }}
          title={tr("Close the dialog and place the field text on the canvas (ghost preview + OSNAP)")}
        >
          {tr("Place on Canvas →")}
        </button>
      </div>
    </>
  );
};

const AttributesModal: React.FC<V3DialogsProps> = (props) => (
  <AttributesPanel
    activeBeditBlock={props.activeBeditBlock}
    doc={props.doc}
    selectedIds={props.selectedIds}
    initialTab={props.initialTab}
    onClose={props.onClose}
    onCommitDoc={props.onCommitDoc}
    onLog={props.onLog}
    onStartCommandState={props.onStartCommandState}
    onOpenSymbolLibrary={props.onOpenSymbolLibrary}
    onOpenCreateBlock={props.onOpenCreateBlock}
    onUxOverlayChange={props.onUxOverlayChange}
    onZoomWindow={props.onZoomWindow}
  />
);
