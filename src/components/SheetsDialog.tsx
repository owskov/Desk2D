import { SheetViewContext, ViewScale } from './SheetViewport';
import { editedView } from '@core/paperHeight';
import { usePanelState } from './panelUndo';
import { SheetActions } from './SheetActions';
import { addPaperSheet, copySheet, moveSheet } from '@core/sheetOrder';
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  type AppLanguage,
  trBi,
  trFmt,
  tUi,
  createId,
  type CadDocument,
  type LayoutConfig,
  PAPER_SIZES_MM,
  type PaperSizeName,
  type PaperViewport,
  nothingToPrintLine,
  mixedMonochromeText,
  nothingToPrintText,
  openLayersLabel,
  pdfFileBase,
  safeFileBase,
  untouchedSheetsLeftOutText,
  sheetPrintsNothing,
  formatSheetLabelWithPaper,
  viewportDocument,
  xrefLayerGroups,
} from '@core/index';
import {
  arrangeViewports,
  resizedSheetName,
  computeViewportModelTransform,
  isLayerHiddenInViewport,
  setLayerHiddenInViewport,
  defaultPublishLayouts,
  drawingBaseName,
  isPristineDefaultLayout,
  isUntouchedPublishSheet,
  sheetPrintsBorder,
  newPaperSheet,
  isStoredUserSheetTitle,
  typedSheetTitle,
  paperLayoutsForPublishing,
  resolveSheetTitle,
  sheetNameTaken,
  viewportFrameCornersInModel,
  viewportsOffPaper,
  isNonPrintingLayerName,
} from '@core/paperSheet';
import { getRasterImageReadyRev, renderCadScene, screenToWorld, subscribeRasterImageReady, viewportFitBox, worldToScreen } from '@renderer/canvasRenderer';
import { refreshDocumentFields } from '@scripting/index';
import { drawingScaleOptions, formatDrawingScale } from '@core/drawingScale';
import { exportMultiLayoutPdf, summarizePdfExportSimplifications } from '@export/index';
import { notePdfExportOutcome } from '@core/resultFeedback';
import { DecimalInput } from './DecimalInput';
import { PdfExportButton } from './PdfExportButton';
import { NestExportChoice } from './NestExportChoice';
import { inspectNestExport, nestExportWarningLine, nestSheetsExportedLog, nestSheetsOnlyDoc } from '@cam/index';
import { useUiI18n } from './UiLanguageContext';
import { OwnTitleBlockHint } from './OwnTitleBlockHint';
import { findOwnTitleBlock } from '@core/titleBlockDetect';
import type { PlotMemoryHandle } from '@core/plotChoices';
import { historyCount, historyLine, historyLineCount, historyPart, renderHistoryText } from '@core/historyMessage';
import { MAX_PRINTED_DIM_TEXT_MM, MIN_PRINTED_DIM_TEXT_MM, publishDimChecks, type SheetDimCheck } from '@core/dimLegibility';

/**
 * Sheets & Viewports dialog (LAYOUT / PAGESETUP / PUBLISH) for preview group `sheets_publish_packaging`.
 * One window, three focused sections — each command opens its own section:
 *   LAYOUT → Sheets & viewports · PAGESETUP → Page setup · PUBLISH → Publish to PDF.
 * Viewports are placed with the mouse on the sheet (MVIEW), not by typing millimetres.
 */

export type SheetsSection = 'sheets' | 'page' | 'publish';

/**
 * Text field that edits a draft and commits once on blur, Enter, Esc or when the dialog closes
 * (one undo step, marks the drawing as changed) — typing never gets lost.
 */
const CommitTextInput: React.FC<{ value: string; onCommit: (v: string) => void; placeholder?: string; testId?: string; focusOnOpen?: boolean }> = ({ value, onCommit, placeholder, testId, focusOnOpen }) => {
  const [draft, setDraft] = useState(value);
  const focused = React.useRef(false);
  const latest = React.useRef({ draft, value, onCommit });
  latest.current = { draft, value, onCommit };
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  const commit = () => {
    const { draft: d, value: v, onCommit: c } = latest.current;
    if (d !== v) c(d);
  };
  // Closing the dialog while the field still has focus (Esc / ✕) keeps what was typed.
  useEffect(() => () => {
    if (focused.current) commit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <input
      type="text"
      value={draft}
      placeholder={placeholder}
      data-testid={testId}
      // Opened by a double-click on the title block: the dialog starts in this field with its text selected.
      data-autofocus={focusOnOpen ? 'select' : undefined}
      onFocus={() => (focused.current = true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        focused.current = false;
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          focused.current = false;
          commit();
        }
      }}
    />
  );
};

export function resolveSheetsSection(initialTab?: string): SheetsSection {
  return initialTab === 'page' || initialTab === 'page:title' ? 'page' : initialTab === 'publish' ? 'publish' : 'sheets';
}

/** The overview stays fitted to the model while the chosen viewport moves. */
function ViewCentre({ doc, vp, da, onPick }: {
  doc: CadDocument;
  vp: PaperViewport;
  da: boolean;
  onPick: (point: { x: number; y: number }) => void;
}) {
  const ref = React.useRef<HTMLCanvasElement>(null);
  const rasterImageRev = useSyncExternalStore(subscribeRasterImageReady, getRasterImageReadyRev);
  const width = 560, height = 220;
  const shown = viewportDocument(doc, vp);
  const fit = viewportFitBox(shown, vp.frozenLayers);
  const camera = {
    ...fit.center,
    zoom: 0.9 * Math.min(width / Math.max(0.001, fit.size.width), height / Math.max(0.001, fit.size.height)),
  };
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    const frozen = new Set(vp.frozenLayers.map(name => name.toLowerCase()));
    renderCadScene(ctx, width, height, {
      ...shown, activeSpace: 'model', tiledVports: 'single', camera,
      entities: frozen.size ? shown.entities.filter(e => !frozen.has(e.layer.toLowerCase())) : shown.entities,
      settings: { ...doc.settings, gridVisible: false },
    }, {
      selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null,
      previewEntities: [], rubberBands: [], selectionBox: null, snap: null,
      cursorScreen: null, cursorWorld: null, basePoint: null, activeCommand: null,
      theme: 'dark', showCrosshair: false,
    });
    const centre = worldToScreen(vp.camera, camera, width, height);
    const vpt = computeViewportModelTransform(vp, doc.settings.units, fit);
    const corners = viewportFrameCornersInModel(vp, vpt).map((c) => worldToScreen(c, camera, width, height));
    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.fillStyle = 'rgba(56,189,248,0.12)';
    ctx.beginPath();
    ctx.moveTo(corners[0].x, corners[0].y);
    for (let i = 1; i < corners.length; i++) ctx.lineTo(corners[i].x, corners[i].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(centre.x, centre.y, 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }, [doc, vp, rasterImageRev]);

  const hint = da ? 'Klik i modellen for at vælge centrum, eller angiv X og Y nedenfor.'
    : 'Click the model to centre this view, or enter X and Y below.';
  return (
    <div style={{ gridColumn: '1 / -1' }}>
      <p className="prop-hint">{hint}</p>
      <canvas ref={ref} width={width} height={height} aria-label={hint}
        style={{ display: 'block', width: '100%', maxWidth: width, cursor: 'crosshair' }}
        onClick={e => {
          const b = e.currentTarget.getBoundingClientRect();
          onPick(screenToWorld({
            x: (e.clientX - b.left) * width / b.width, y: (e.clientY - b.top) * height / b.height,
          }, camera, width, height));
        }} />
    </div>
  );
}

export interface SheetsDialogProps {
  initialTab?: string;
  doc: CadDocument;
  exportDoc?: CadDocument;
  uiLang?: AppLanguage;
  onClose: () => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void | Promise<{ saved: boolean }>;
  onRunCommand?: (cmd: string) => void;
  /** The PDF dialog's choices for this drawing: without sheets, Desk2D's title block is one choice in both dialogs. */
  plotMemory?: PlotMemoryHandle;
}

/** Sheets named in full in Publish's dimension check; the rest fold under "+N more sheets". */
const PUBLISH_DIM_LINES = 3;

export const SheetsDialog: React.FC<SheetsDialogProps> = ({
  initialTab,
  doc,
  exportDoc,
  uiLang = 'en',
  onClose,
  onCommitDoc,
  onLog,
  onDownloadBlob,
  onRunCommand,
  plotMemory,
}) => {
  const { tr } = useUiI18n();
  const da = uiLang === 'da';
  const t = (en: string, dk: string) => trBi(en, dk, uiLang);
  const [section, setSection] = useState<SheetsSection>(resolveSheetsSection(initialTab));
  useEffect(() => setSection(resolveSheetsSection(initialTab)), [initialTab]);

  const initialLayoutId =
    doc.activeSpace !== 'model' && doc.layouts.some((l) => l.id === doc.activeSpace)
      ? doc.activeSpace
      : doc.layouts[0]?.id ?? '';
  const [selId, setSelId] = useState(initialLayoutId);
  const defaultSize: PaperSizeName = doc.settings.units === 'in' || doc.settings.units === 'ft' ? 'ArchD' : 'A3';
  const [newName, setNewName] = useState('');
  const [newSize, setNewSize] = usePanelState<PaperSizeName>(defaultSize);
  const [newOrientation, setNewOrientation] = usePanelState<'landscape' | 'portrait'>('landscape');
  // Undoing a copy removes the selected id. Show the restored source, and keep the id for Redo.
  const activeLayout = doc.layouts.find(l => l.id === selId)
    ?? doc.layouts.find(l => l.id === doc.activeSpace)
    ?? doc.layouts[0];
  const [renameDraft, setRenameDraft] = useState(activeLayout?.name ?? '');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // A sheet name is used once: a rename or new sheet with a name another sheet (or the Model tab) has is refused.
  const [nameTakenFor, setNameTakenFor] = useState<'rename' | 'add' | null>(null);
  const reservedNames = [tUi('status.model', uiLang)];
  const [openDetails, setOpenDetails] = useState<Record<string, boolean>>({});
  const sheetView = React.useContext(SheetViewContext);
  const layerPanelId = initialTab?.startsWith('vp-layers:') ? initialTab.slice('vp-layers:'.length) : undefined;

  const [chosen, setChosen] = useState(layerPanelId ?? sheetView?.vp?.id);
  const selectedView = React.useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (section === 'sheets') selectedView.current?.scrollIntoView({ block: 'nearest' });
  }, [section, selId]);

  useEffect(() => {
    setRenameDraft(activeLayout?.name ?? '');
    setConfirmDeleteId(null);
    setNameTakenFor((p) => (p === 'rename' ? null : p));
  }, [activeLayout?.id, activeLayout?.name]);

  // ---- Publish state ----
  const sourceDoc = exportDoc ?? doc;
  const modelOnly = sourceDoc.layouts.length === 0;
  const modelOutput = modelOnly ? plotMemory?.modelOutput() : undefined;
  const publishDoc = modelOnly
    ? { ...sourceDoc, layouts: paperLayoutsForPublishing(sourceDoc).map(l => ({ ...l, ...modelOutput })) }
    : sourceDoc;
  // Only an explicit tick is a panel edit. Recomputing defaults after a rename must not consume Undo.
  const [publishChoices, setPublishChoices] = usePanelState(() => new Map<string, boolean>());
  const publishIds = useMemo(() => {
    const ids = new Set(defaultPublishLayouts(publishDoc.layouts).map((l) => l.id));
    for (const [id, checked] of publishChoices) {
      if (checked) ids.add(id);
      else ids.delete(id);
    }
    return ids;
  }, [publishDoc.layouts, publishChoices]);
  const [customPublishName, setPublishName] = useState<string>();
  const [publishLayers, setPublishLayers] = usePanelState(true);
  // Model only: the page is not a saved sheet, so the choice lives in the dialog (like Plot without sheets).
  const [modelTitleBlock, setModelTitleBlock] = usePanelState<boolean | null>(() => modelOutput?.showTitleBlock ?? null);
  const [modelBorder, setModelBorder] = usePanelState<boolean | undefined>(() => modelOutput?.showSheetBorder);
  const [extraTitleBlocks, setExtraTitleBlocks] = usePanelState<Set<string>>(() => new Set());
  const [publishResult, setPublishResult] = useState<string | null>(null);
  // After NEST: Publish offers the sheets only like Export DXF and starts on it (nest-eksport-rest User Test R1 B2).
  const nestInfo = useMemo(() => inspectNestExport(sourceDoc), [sourceDoc]);
  const [nestSheetsOnly, setNestSheetsOnly] = usePanelState(nestInfo.ask);
  // Arrange outcome shown in the dialog itself (the command log is hidden behind the modal).
  const [arrangeMsg, setArrangeMsg] = useState<string | null>(null);
  useEffect(() => setArrangeMsg(null), [selId, section]);

  const updateLayout = (layoutId: string, patch: (l: LayoutConfig) => LayoutConfig, pushUndo = true) => {
    onCommitDoc((d) => ({ ...d, layouts: d.layouts.map((l) => (l.id === layoutId ? patch(l) : l)) }), pushUndo);
  };

  const updateViewport = (vpId: string, updater: (vp: PaperViewport) => PaperViewport) => {
    if (!activeLayout) return;
    updateLayout(activeLayout.id, (l) => ({ ...l, viewports: editedView((l.viewports ?? []).map((v) => (v.id === vpId ? updater(v) : v)), vpId) }));
  };

  const commitLayoutRename = () => {
    if (!activeLayout) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenameDraft(activeLayout.name);
      return;
    }
    // Unchanged (also the blur right after Enter on a refused name): keep any note as it is.
    if (trimmed === activeLayout.name) return;
    if (sheetNameTaken(doc.layouts, trimmed, activeLayout.id, reservedNames)) {
      setRenameDraft(activeLayout.name);
      setNameTakenFor('rename');
      return;
    }
    setNameTakenFor(null);
    const layoutId = activeLayout.id;
    onCommitDoc(
      (d) => refreshDocumentFields({ ...d, layouts: d.layouts.map((l) => (l.id === layoutId ? { ...l, name: trimmed, autoName: false } : l)) }),
      true,
    );
    onLog([historyLine('LAYOUT: Renamed sheet "{from}" to "{to}".', { from: activeLayout.name, to: trimmed })]);
  };

  const deleteActiveLayout = () => {
    if (!activeLayout || doc.layouts.length <= 1) return;
    if (confirmDeleteId !== activeLayout.id) {
      setConfirmDeleteId(activeLayout.id);
      return;
    }
    const remaining = doc.layouts.filter((l) => l.id !== activeLayout.id);
    onCommitDoc(
      (d) => {
        const nextLayouts = d.layouts.filter((l) => l.id !== activeLayout.id);
        return refreshDocumentFields({
          ...d,
          layouts: nextLayouts,
          activeSpace: d.activeSpace === activeLayout.id ? (nextLayouts[0]?.id ?? 'model') : d.activeSpace,
        });
      },
      true,
    );
    if (remaining[0]) setSelId(remaining[0].id);
    setConfirmDeleteId(null);
    onLog([historyLine('LAYOUT: Deleted sheet "{name}" (Ctrl+Z restores it).', { name: activeLayout.name })]);
  };

  const addLayout = () => {
    const typed = newName.trim();
    if (typed && sheetNameTaken(doc.layouts, typed, undefined, reservedNames)) {
      setNameTakenFor('add');
      return;
    }
    setNameTakenFor(null);
    const nl = newPaperSheet(doc, uiLang, { name: typed, paperSize: newSize, orientation: newOrientation });
    onCommitDoc(d => addPaperSheet(d, nl), true);
    setSelId(nl.id);
    setNewName('');
    onLog([historyLine('LAYOUT: Created sheet "{name}" ({paper} {orientation}).', {
      name: nl.name, paper: nl.paperSize, orientation: historyPart(nl.orientation === 'portrait' ? 'portrait' : 'landscape'),
    })]);
  };

  // An auto-named sheet ("Layout 1 (A3)") follows its paper, as in Plot, so the tab never names the wrong paper.
  const changePaperSize = (paperSize: PaperSizeName) => {
    if (!activeLayout) return;
    const name = resizedSheetName(activeLayout, paperSize, doc.layouts);
    const keep = name === activeLayout.name;
    const layoutId = activeLayout.id;
    onCommitDoc(
      (d) => {
        const next = { ...d, layouts: d.layouts.map((l) => (l.id === layoutId ? { ...l, paperSize, name: keep ? l.name : name } : l)) };
        return keep ? next : refreshDocumentFields(next);
      },
      true,
    );
  };

  const startViewportPlacement = () => {
    if (!activeLayout) return;
    if (doc.activeSpace !== activeLayout.id) onCommitDoc((d) => ({ ...d, activeSpace: activeLayout.id }), false);
    onClose();
    onRunCommand?.('MVIEW');
  };

  const offPaper = activeLayout ? viewportsOffPaper(activeLayout) : [];
  const offPaperLocked = offPaper.filter((v) => v.locked).length;
  const offPaperFree = offPaper.length - offPaperLocked;

  const autoArrange = () => {
    if (!activeLayout) return;
    const free = (activeLayout.viewports ?? []).filter((v) => !v.locked).length;
    if (free === 0) {
      setArrangeMsg(t('All viewports on this sheet are locked — untick Lock to arrange one.', 'Alle visningsvinduer på arket er låst. Fjern fluebenet ved Lås for at arrangere et vindue.'));
      onLog(['MVIEW: All viewports on this sheet are locked — unlock one to arrange it.']);
      return;
    }
    const arranged = arrangeViewports(activeLayout);
    if (!arranged) {
      setArrangeMsg(t('No room to arrange around the locked viewports — unlock or move them first.', 'Der er ikke plads omkring de låste visningsvinduer — lås dem op eller flyt dem først.'));
      onLog(['MVIEW: No room to arrange around the locked viewports — unlock or move them first.']);
      return;
    }
    // Show the result: the arranged sheet becomes the active space (one undo step with the arrange).
    const layoutId = activeLayout.id;
    onCommitDoc((d) => ({
      ...d,
      activeSpace: layoutId,
      layouts: d.layouts.map((l) => (l.id === layoutId ? { ...l, viewports: arrangeViewports(l) ?? l.viewports } : l)),
    }));
    setArrangeMsg(free === 1
      ? t('Arranged 1 viewport(s) — the sheet is shown when you close this window.', 'Arrangerede 1 visningsvindue — arket vises, når du lukker vinduet.')
      : trFmt('Arranged {v0} viewport(s) — the sheet is shown when you close this window.', { v0: free }, uiLang));
    onLog([historyLineCount(free,
      'MVIEW: Arranged 1 viewport to fill the drawing area of "{sheet}" (locked viewports stay in place).',
      'MVIEW: Arranged {count} viewports to fill the drawing area of "{sheet}" (locked viewports stay in place).',
      { sheet: activeLayout.name })]);
  };

  const selectedSheetIds = publishDoc.layouts.filter(l => publishIds.has(l.id)).map(l => l.id);
  // Desk2D's title block: the same per-sheet choice as Plot and Page setup (saved with the drawing).
  // The drawing's own title block, per sheet (the same test as the PDF dialog and the import of a file).
  const ownTitleOf = (l: LayoutConfig) => findOwnTitleBlock(publishDoc, l);
  // Without sheets, or on an auto sheet nobody set up, the same rule as the PDF dialog: the drawing's own title block
  // turns Desk2D's off unless it was ticked in this dialog or the PDF dialog.
  const automaticOff = (l: LayoutConfig) => isPristineDefaultLayout(l) && ownTitleOf(l).status === 'found';
  const titleBlockOn = (l: LayoutConfig) => {
    if (modelOnly) return modelTitleBlock ?? (l.showTitleBlock !== false && ownTitleOf(l).status !== 'found');
    return automaticOff(l) ? extraTitleBlocks.has(l.id) : l.showTitleBlock !== false;
  };
  const selectedSheets = publishDoc.layouts.filter((l) => publishIds.has(l.id));
  // The suggestion follows a single sheet through Undo/Redo. Never rewrite a name the user typed.
  const sheetName = !modelOnly && selectedSheets.length === 1 ? selectedSheets[0].name.trim() : '';
  // The same rule as PLOT (pdf-ark-filnavn-01): one sheet is named, and black and white pages add _mono.
  const publishMono = selectedSheets.length > 0 && selectedSheets.every((l) => l.monochrome);
  const publishName = customPublishName ?? pdfFileBase({ drawing: publishDoc.name, sheet: sheetName, monochrome: publishMono });
  // Every chosen sheet would be empty: its objects are all on Plot-off (DEFPOINTS), hidden or frozen layers.
  const publishSheetsOnly = nestInfo.ask && nestSheetsOnly;
  const publishPrintsNothing = useMemo(() => {
    const d = publishSheetsOnly ? nestSheetsOnlyDoc(publishDoc, '', { forPlot: true }) : publishDoc;
    const chosen = d.layouts.filter((l) => publishIds.has(l.id));
    return chosen.length > 0 && chosen.every((l) => sheetPrintsNothing(d, l));
  }, [publishDoc, publishIds, publishSheetsOnly]);
  // The same dimension check as Plot, for every chosen sheet. It warns and never blocks the export.
  const publishDims = useMemo(() => {
    const d = publishSheetsOnly ? nestSheetsOnlyDoc(publishDoc, '', { forPlot: true }) : publishDoc;
    return publishDimChecks(d, d.layouts.filter((l) => publishIds.has(l.id)));
  }, [publishDoc, publishIds, publishSheetsOnly]);
  const titleBlockCount = selectedSheets.filter(titleBlockOn).length;
  // Said before the export, the same as Export All as PDF: untouched default sheets not ticked, and mixed colour.
  const publishUntouchedLeftOut = modelOnly ? 0 : publishDoc.layouts.filter((l) => isUntouchedPublishSheet(l) && !publishIds.has(l.id)).length;
  const publishBwSheets = selectedSheets.filter((l) => l.monochrome).length;
  const ownTitleSheets = selectedSheets.filter((l) => ownTitleOf(l).status === 'found');
  const setPublishTitleBlock = (on: boolean) => {
    if (modelOnly) {
      setModelTitleBlock(on);
      return;
    }
    // On an untouched sheet with its own title, true is already stored. Opt in only for this dialog.
    const ids = new Set<string>();
    const extra = new Set(extraTitleBlocks);
    for (const l of selectedSheets) {
      if (automaticOff(l)) {
        if (on) extra.add(l.id);
        else extra.delete(l.id);
      } else if (titleBlockOn(l) !== on) ids.add(l.id);
    }
    setExtraTitleBlocks(extra);
    if (!ids.size) return;
    onCommitDoc((d) => ({ ...d, layouts: d.layouts.map((l) => (ids.has(l.id) ? { ...l, showTitleBlock: on } : l)) }), true);
  };
  const publishLayout = (l: LayoutConfig): LayoutConfig => ({
    ...l,
    showTitleBlock: titleBlockOn(l),
    showSheetBorder: modelOnly ? modelBorder : l.showSheetBorder,
  });
  const borderSheets = selectedSheets.filter((l) => l.pageMargin !== 'full');
  const borderCount = borderSheets.filter((l) => sheetPrintsBorder(publishDoc, publishLayout(l))).length;
  const setPublishBorder = (on: boolean) => {
    if (modelOnly) return setModelBorder(on);
    const ids = new Set(borderSheets.map((l) => l.id));
    onCommitDoc((d) => ({ ...d, layouts: d.layouts.map((l) => (ids.has(l.id) ? { ...l, showSheetBorder: on } : l)) }), true);
  };
  const borderBoxRef = React.useRef<HTMLInputElement>(null);
  const titleBlockBoxRef = React.useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (borderBoxRef.current) borderBoxRef.current.indeterminate = borderCount > 0 && borderCount < borderSheets.length;
    if (titleBlockBoxRef.current) titleBlockBoxRef.current.indeterminate = titleBlockCount > 0 && titleBlockCount < selectedSheets.length;
  });
  const publish = () => {
    const ids = selectedSheetIds;
    if (ids.length === 0) return;
    if (publishPrintsNothing) {
      onLog([nothingToPrintLine('PUBLISH')]);
      return;
    }
    const sheetsOnly = nestInfo.ask && nestSheetsOnly;
    // Sheets only: the viewports show the packed parts only (no originals, sheet frames or labels).
    const plotDoc = sheetsOnly ? nestSheetsOnlyDoc(publishDoc, '', { forPlot: true }) : publishDoc;
    const titledDoc: CadDocument = {
      ...plotDoc,
      layouts: plotDoc.layouts.map(publishLayout),
    };
    const fileName = `${safeFileBase(`${publishName}${sheetsOnly ? '_sheets' : ''}`)}.pdf`;
    try {
      // Same PDF engine as Sheet Set → identical result incl. toggleable PDF layers (OCG).
      const bytes = exportMultiLayoutPdf(titledDoc, ids, { includeLayers: publishLayers, lang: uiLang });
      const notices = summarizePdfExportSimplifications(publishDoc);
      const download = onDownloadBlob(new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), fileName);
      if (modelOnly && download) void download.then(({ saved }) => {
        if (saved) plotMemory?.setModelOutput(titledDoc.layouts[0]);
      });
      const msg = trFmt(publishLayers
        ? 'Saved "{v0}" — {v1} page(s) with PDF layers ({v2} KB).'
        : 'Saved "{v0}" — {v1} page(s) ({v2} KB).',
      { v0: fileName, v1: ids.length, v2: Math.round(bytes.length / 1024) }, uiLang);
      setPublishResult(msg);
      onLog([
        historyLineCount(ids.length, 'PUBLISH: Exported 1-sheet Vector PDF "{file}"{layers}.', 'PUBLISH: Exported {count}-sheet Vector PDF "{file}"{layers}.', {
          file: fileName, layers: publishLayers ? historyPart(' with PDF layers (OCG)') : '',
        }),
        ...(notices.length > 0 ? [historyLine('PDF export notice: {notices}.', { notices: notices.join('; ') })] : []),
        ...(sheetsOnly ? [nestSheetsExportedLog(fileName, nestInfo, uiLang)] : []),
        ...(nestInfo.doubled && !sheetsOnly ? [nestExportWarningLine('publish')] : []),
      ]);
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      setPublishResult(`PUBLISH failed: ${m}`);
      onLog([historyLine('PUBLISH failed: {error}', { error: m })]);
      notePdfExportOutcome('failed');
    }
  };

  const mmText = (v: number) => new Intl.NumberFormat(uiLang, { maximumFractionDigits: v < 1 ? 2 : 1 }).format(v);
  const publishDimLine = (c: SheetDimCheck) => {
    const r = c.result;
    const scale = `${r.estimated ? '≈' : ''}${formatDrawingScale(r.scale)}`;
    const sheet = formatSheetLabelWithPaper(modelOnly ? t('Whole model', 'Hele modellen') : c.name, c.paperSize);
    const line = r.status === 'tooLarge'
      ? trFmt('{sheet}, {scale}: text {text} mm (maximum {max} mm)', { sheet, scale, text: mmText(r.textMm), max: mmText(MAX_PRINTED_DIM_TEXT_MM) }, uiLang)
      : r.fixKind === 'arrows'
        ? trFmt('{sheet}, {scale}: arrows {arrow} mm (minimum {min} mm)', { sheet, scale, arrow: mmText(r.arrowMm), min: mmText(MIN_PRINTED_DIM_TEXT_MM) }, uiLang)
        : trFmt('{sheet}, {scale}: text {text} mm (minimum {min} mm)', { sheet, scale, text: mmText(r.textMm), min: mmText(MIN_PRINTED_DIM_TEXT_MM) }, uiLang);
    return (
      <li key={c.layoutId} data-testid="sheets-publish-dim-item">
        {line}{' '}
        {onRunCommand && !modelOnly && (
          <button
            type="button"
            className="mini-btn"
            data-testid="sheets-publish-dim-plot"
            onClick={() => {
              // Plot opens on the active sheet: show that sheet and its fix.
              if (doc.activeSpace !== c.layoutId) onCommitDoc((d) => ({ ...d, activeSpace: c.layoutId }), false);
              onClose();
              onRunCommand('PLOT');
            }}
          >
            {tr('Fix in Plot →')}
          </button>
        )}
      </li>
    );
  };

  const sectionBtn = (id: SheetsSection, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={section === id}
      data-testid={`sheets-section-${id}`}
      className={`mini-btn ${section === id ? 'accent' : ''}`}
      onClick={() => setSection(id)}
    >
      {label}
    </button>
  );

  const windowCount = (n: number) => n === 1 ? '1 visningsvindue' : `${n} visningsvinduer`;
  const vpCount = (l: LayoutConfig) => l.viewports?.length ?? 0;
  const scaleText = (sc: number) => formatDrawingScale(sc, t('Fit (auto)', 'Tilpas (auto)'));

  return (
    <>
      <div className="modal-header">
        <h3>
          {t('Sheets & Viewports', 'Ark og visningsvinduer')}{' '}
          <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-dim)' }}>{tr("LAYOUT · PAGESETUP · MVIEW · PUBLISH")}</span>
        </h3>
        <button type="button" onClick={onClose} aria-label={t('Close dialog', 'Luk vindue')} title={t('Close (Esc)', 'Luk (Esc)')}>✕</button>
      </div>
      <div className="mini-row" role="tablist" style={{ flex: 'none', margin: '10px 14px 0', flexWrap: 'wrap' }}>
        {sectionBtn('sheets', t('Sheets & viewports', 'Ark og visningsvinduer'))}
        {sectionBtn('page', t('Page setup', 'Sideopsætning'))}
        {sectionBtn('publish', t('Publish to PDF', 'Publicér til PDF'))}
      </div>
      <div className="modal-body">
        {section !== 'publish' && (
          <div className="sheets-overview-grid" data-testid="sheets-overview-grid" aria-label={t('Sheets', 'Ark')}>
            {doc.layouts.map((l) => {
              const isSelected = activeLayout?.id === l.id;
              const isLandscape = l.orientation !== 'portrait';
              const vps = l.viewports ?? [];
              const pw = isLandscape ? 38 : 26;
              const ph = isLandscape ? 26 : 38;
              return (
                <button
                  key={l.id}
                  type="button"
                  data-testid={`sheet-card-${l.id}`}
                  aria-pressed={isSelected}
                  className={`sheet-overview-card ${isSelected ? 'active' : ''}`}
                  onClick={() => {
                    setSelId(l.id);
                    onCommitDoc((d) => ({ ...d, activeSpace: l.id }), false);
                  }}
                >
                  <svg className="sheet-mini-svg" viewBox="0 0 44 44" aria-hidden="true">
                    <rect
                      x={(44 - pw) / 2}
                      y={(44 - ph) / 2}
                      width={pw}
                      height={ph}
                      rx={1.5}
                      fill="var(--bg-canvas)"
                      stroke="currentColor"
                      strokeWidth={1.2}
                    />
                    <rect
                      x={(44 - pw) / 2 + 2.5}
                      y={(44 - ph) / 2 + 2.5}
                      width={pw - 5}
                      height={ph - 5}
                      fill="none"
                      stroke="currentColor"
                      strokeOpacity={0.35}
                      strokeWidth={0.7}
                    />
                    {vps.length > 0 ? (
                      <rect
                        x={(44 - pw) / 2 + 5}
                        y={(44 - ph) / 2 + 5}
                        width={Math.max(6, pw - 14)}
                        height={Math.max(6, ph - 12)}
                        fill="currentColor"
                        fillOpacity={0.14}
                        stroke="currentColor"
                        strokeDasharray="2 1.5"
                        strokeWidth={0.8}
                      />
                    ) : (
                      <line
                        x1={(44 - pw) / 2 + 6}
                        y1={22}
                        x2={(44 + pw) / 2 - 6}
                        y2={22}
                        stroke="currentColor"
                        strokeOpacity={0.4}
                        strokeWidth={0.9}
                      />
                    )}
                    {l.showTitleBlock !== false && (
                      <rect
                        x={(44 + pw) / 2 - 11}
                        y={(44 + ph) / 2 - 6.5}
                        width={8.5}
                        height={4}
                        fill="currentColor"
                        fillOpacity={0.4}
                      />
                    )}
                  </svg>
                  <div className="sheet-overview-meta">
                    <div className="sheet-overview-name">
                      {l.name} · {vps.length === 0
                        ? t('auto view', 'auto-visning')
                        : da ? windowCount(vps.length) : renderHistoryText(historyCount(vps.length, '1 viewport', '{count} viewports'), uiLang)}
                    </div>
                    <div className="sheet-overview-pills">
                      <span className="sheet-meta-pill">{l.paperSize}</span>
                      <span className="sheet-meta-pill">{isLandscape ? t('Landscape', 'Liggende') : t('Portrait', 'Stående')}</span>
                      {/* With viewports, each viewport's own scale is what prints (as in Plot); the page scale only without. */}
                      {(vps.length > 0 ? [...new Set(vps.map((v) => v.scale).filter((s) => s > 0))] : l.scale > 0 ? [l.scale] : []).map((s) => (
                        <span key={s} className="sheet-meta-pill" data-testid="sheet-overview-scale">{formatDrawingScale(s)}</span>
                      ))}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {section === 'sheets' && (
          <>
            <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="text"
                aria-label={t('New sheet name', 'Navn på nyt ark')}
                placeholder={t('New sheet name…', 'Navn på nyt ark…')}
                style={{ flex: '1 1 140px', minWidth: 0 }}
                value={newName}
                onChange={(e) => {
                  setNewName(e.target.value);
                  if (nameTakenFor === 'add') setNameTakenFor(null);
                }}
              />
              <select aria-label={t('Paper size', 'Papirformat')} value={newSize} onChange={(e) => setNewSize(e.target.value as PaperSizeName)}>
                {(Object.keys(PAPER_SIZES_MM) as PaperSizeName[]).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <select aria-label={t('Orientation', 'Retning')} value={newOrientation} onChange={(e) => setNewOrientation(e.target.value as 'landscape' | 'portrait')}>
                <option value="landscape">{t('Landscape', 'Liggende')}</option>
                <option value="portrait">{t('Portrait', 'Stående')}</option>
              </select>
              <button type="button" className="btn-secondary" onClick={addLayout}>{t('+ Add sheet', '+ Tilføj ark')}</button>
              {nameTakenFor === 'add' && <span role="alert" data-testid="sheets-name-taken" className="prop-hint" style={{ flexBasis: '100%' }}>{tr('Name already used.')}</span>}
            </div>

            {activeLayout && (
              <div className="layer-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 200px', minWidth: 0 }}>
                    <input
                      type="text"
                      aria-label={t('Sheet name', 'Arkets navn')}
                      style={{ flex: '1 1 120px', minWidth: 0, fontWeight: 600 }}
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={commitLayoutRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          // Blur is the single commit path, including Enter followed by a click.
                          e.currentTarget.blur();
                        }
                      }}
                    />
                    <span style={{ fontSize: 11, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
                      {activeLayout.paperSize} · {activeLayout.orientation === 'landscape' ? t('landscape', 'liggende') : t('portrait', 'stående')}
                    </span>
                    {nameTakenFor === 'rename' && <span role="alert" data-testid="sheets-name-taken" className="prop-hint">{tr('Name already used.')}</span>}
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    <SheetActions
                      lang={uiLang}
                      index={doc.layouts.indexOf(activeLayout)}
                      count={doc.layouts.length}
                      onCopy={() => {
                        const id = createId('layout');
                        onCommitDoc(d => copySheet(d, activeLayout.id, id), true);
                        setSelId(id);
                      }}
                      onMove={to => {
                        setConfirmDeleteId(null);
                        onCommitDoc(d => moveSheet(d, activeLayout.id, to), true);
                      }}
                    />
                    {doc.layouts.length > 1 && (
                      <button
                        type="button"
                        className={`mini-btn ${confirmDeleteId === activeLayout.id ? 'danger' : ''}`}
                        style={{ flex: '0 0 auto' }}
                        data-testid="sheets-delete-sheet"
                        onClick={deleteActiveLayout}
                        title={t('Ctrl+Z restores a deleted sheet', 'Ctrl+Z gendanner et slettet ark')}
                      >
                        {confirmDeleteId === activeLayout.id ? t('Click again to delete', 'Klik igen for at slette') : t('Delete sheet…', 'Slet ark…')}
                      </button>
                    )}
                    {vpCount(activeLayout) > 0 && (
                      <button type="button" className="mini-btn" style={{ flex: '0 0 auto' }} onClick={autoArrange} title={t('Resize all viewports to fill the drawing area', 'Tilpas alle visningsvinduer, så de fylder tegningsfeltet')}>
                        {t('Auto-arrange', 'Fordel automatisk')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ flex: '0 0 auto' }}
                      data-testid="sheets-place-viewport"
                      onClick={startViewportPlacement}
                      title={t('Close this window and click two corners on the sheet (MVIEW)', 'Luk vinduet og klik to hjørner på arket (MVIEW)')}
                    >
                      {t('Place viewport on sheet →', 'Placér visningsvindue på arket →')}
                    </button>
                  </div>
                </div>
                {vpCount(activeLayout) === 0 ? (
                  <p className="prop-hint">
                    {t(
                      'This sheet shows the whole model automatically (no viewport yet). Click "Place viewport on sheet" and click two corners on the paper to show a part of the model at a fixed scale.',
                      'Arket viser hele modellen automatisk. Klik "Placér visningsvindue på arket" og klik på to hjørner på papiret for at vise et udsnit i fast målestok.',
                    )}
                  </p>
                ) : (
                  (activeLayout.viewports ?? []).map((vp, idx) => {
                    const detailsOpen = Boolean(openDetails[vp.id]);
                    const choose = () => {
                      setChosen(vp.id);
                      if (sheetView?.layout.id === activeLayout.id) sheetView.pick(vp.id);
                    };
                    return (
                      <div key={vp.id} ref={chosen === vp.id ? selectedView : null}
                        data-view-selected={chosen === vp.id || undefined} onFocus={choose} onClick={choose}
                        style={{ borderTop: '1px solid var(--border)', paddingTop: 6, marginTop: 6, fontSize: 11 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong>{t('Viewport', 'Visningsvindue')} {idx + 1}</strong>
                          <label style={{ display: 'inline-flex', flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                            {t('Scale', 'Målestok')}
                            <ViewScale doc={doc} vp={vp} index={idx} change={next => updateViewport(vp.id, () => next)} />
                          </label>
                          <label style={{ display: 'inline-flex', flexDirection: 'row', alignItems: 'center', gap: 3 }} title={t('Locked viewports keep their scale and position', 'Låste visningsvinduer beholder målestok og placering')}>
                            <input type="checkbox" checked={vp.locked} onChange={(e) => updateViewport(vp.id, (v) => ({ ...v, locked: e.target.checked }))} />
                            {t('Lock', 'Lås')}
                          </label>
                          {(() => {
                            // »Print border«: the frame around the view in PDF and print. The view itself always prints.
                            const offLayer = vp.layer && isNonPrintingLayerName(doc, vp.layer) ? vp.layer : '';
                            const tip = offLayer
                              ? trFmt('The frame is on layer {layer}, which does not print, so it stays off the paper.', { layer: offLayer }, uiLang)
                              : t('Show the frame around this view in PDF and print. Turn it off for a clean sheet without a box around the drawing.', 'Vis rammen om visningen i PDF og udskrift. Slå den fra for et rent ark uden kasse om tegningen.');
                            return (
                              <label style={{ display: 'inline-flex', flexDirection: 'row', alignItems: 'center', gap: 3 }} title={tip}>
                                <input
                                  type="checkbox"
                                  data-testid="sheets-vp-print-border"
                                  aria-label={trFmt('Viewport {v0}: print border', { v0: idx + 1 }, uiLang)}
                                  checked={!offLayer && vp.plotBorder !== false}
                                  disabled={Boolean(offLayer)}
                                  onChange={(e) => updateViewport(vp.id, (v) => ({ ...v, plotBorder: e.target.checked }))}
                                />
                                {t('Print border', 'Udskriv ramme')}
                              </label>
                            );
                          })()}
                          <button
                            type="button"
                            className="mini-btn"
                            style={{ flex: '0 0 auto' }}
                            aria-expanded={detailsOpen}
                            onClick={() => setOpenDetails((p) => ({ ...p, [vp.id]: !detailsOpen }))}
                          >
                            {detailsOpen ? t('Hide details', 'Skjul detaljer') : t('Model view, position & size…', 'Udsnit, placering og størrelse…')}
                          </button>
                          <button
                            type="button"
                            className="mini-btn"
                            style={{ flex: '0 0 auto', marginLeft: 'auto' }}
                            onClick={() => updateLayout(activeLayout.id, (l) => ({ ...l, viewports: (l.viewports ?? []).filter((v) => v.id !== vp.id) }))}
                          >
                            {t('Remove', 'Fjern')}
                          </button>
                        </div>
                        {detailsOpen && (
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6, marginTop: 6 }}>
                            {vp.scale > 0 && !vp.locked ? (
                              <ViewCentre doc={doc} vp={vp} da={da}
                                onPick={point => updateViewport(vp.id, v => ({ ...v, camera: { ...v.camera, ...point } }))} />
                            ) : (
                              <p className="prop-hint" style={{ gridColumn: '1 / -1' }}>
                                {vp.locked ? t('Unlock this viewport to choose its centre.', 'Lås visningsvinduet op for at vælge centrum.')
                                  : t('Fit shows the whole model. Choose a fixed scale above to centre a detail.',
                                    'Tilpas viser hele modellen. Vælg en fast målestok ovenfor for at centrere en detalje.')}
                              </p>
                            )}
                            {([
                              ['x', t('Left edge X (mm)', 'Venstre kant X (mm)'), vp.x, -5000, 5000],
                              ['y', t('Bottom edge Y (mm)', 'Nederste kant Y (mm)'), vp.y, -5000, 5000],
                              ['width', t('Width (mm)', 'Bredde (mm)'), vp.width, 5, 5000],
                              ['height', t('Height (mm)', 'Højde (mm)'), vp.height, 5, 5000],
                            ] as const).map(([key, label, val, mn, mx]) => (
                              <label key={key}>
                                {label}
                                <DecimalInput value={val} min={mn} max={mx} step={1} onChange={(n) => updateViewport(vp.id, (v) => ({ ...v, [key]: n }))} />
                              </label>
                            ))}
                            <label title={t('The model point shown in the middle of this viewport', 'Det punkt i modellen, der vises midt i visningsvinduet')}>
                              {t('Model centre X', 'Modellens midte X')}
                              <DecimalInput value={vp.camera.x} min={-1e9} max={1e9} step={10} disabled={vp.locked} onChange={(n) => updateViewport(vp.id, (v) => (v.locked ? v : { ...v, camera: { ...v.camera, x: n } }))} />
                            </label>
                            <label title={t('The model point shown in the middle of this viewport', 'Det punkt i modellen, der vises midt i visningsvinduet')}>
                              {t('Model centre Y', 'Modellens midte Y')}
                              <DecimalInput value={vp.camera.y} min={-1e9} max={1e9} step={10} disabled={vp.locked} onChange={(n) => updateViewport(vp.id, (v) => (v.locked ? v : { ...v, camera: { ...v.camera, y: n } }))} />
                            </label>
                          </div>
                        )}
                        <div
                          role="group"
                          aria-label={trFmt('Viewport {v0} layers', { v0: idx + 1 }, uiLang)}
                          style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6, flexWrap: 'wrap' }}
                        >
                          <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>{t('Hide layers in this viewport only (VP Freeze):', 'Skjul lag kun i dette visningsvindue (VP Freeze):')}</span>
                          {doc.layers.map((l, layerIndex) => {
                            const frozen = isLayerHiddenInViewport(vp, l.name);
                            return (
                              <button
                                key={l.name}
                                type="button"
                                data-autofocus={vp.id === layerPanelId && layerIndex === 0 ? 'true' : undefined}
                                aria-pressed={frozen}
                                className={`mini-btn ${frozen ? 'accent' : ''}`}
                                style={{ flex: '0 0 auto', fontSize: 9.5, height: 18, padding: '0 5px' }}
                                onClick={() =>
                                  updateViewport(vp.id, (v) => setLayerHiddenInViewport(v, l.name, !frozen))
                                }
                              >
                                {frozen ? '⊘ ' : ''}{l.name}
                              </button>
                            );
                          })}
                          {/* xref-lag-i-laglisten-01: an Xref's layers are `x|A`, apart from this drawing's A. */}
                          {xrefLayerGroups(doc).map((g) => (
                            <details key={g.name} className="vp-xref-layers" data-testid="vp-xref-layers" style={{ flex: '1 0 100%' }}>
                              <summary style={{ fontSize: 10, color: 'var(--text-dim)', cursor: 'pointer' }}>
                                {trFmt('Xref {name}: {count} layers', { name: g.name, count: g.layers.length }, uiLang)}
                              </summary>
                              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                                {g.layers.map((r) => {
                                  const frozen = isLayerHiddenInViewport(vp, r.qualified);
                                  return (
                                    <button
                                      key={r.qualified}
                                      type="button"
                                      aria-pressed={frozen}
                                      data-layer={r.qualified}
                                      className={`mini-btn ${frozen ? 'accent' : ''}`}
                                      style={{ flex: '0 0 auto', fontSize: 9.5, height: 18, padding: '0 5px' }}
                                      onClick={() => updateViewport(vp.id, (v) => setLayerHiddenInViewport(v, r.qualified, !frozen))}
                                    >
                                      {frozen ? '⊘ ' : ''}{r.qualified}
                                    </button>
                                  );
                                })}
                              </div>
                            </details>
                          ))}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </>
        )}

        {section === 'page' && activeLayout && offPaper.length > 0 && (
          <div role="status" data-testid="sheets-off-paper" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8, color: 'var(--warning, #b45309)' }}>
            {offPaperFree > 0 && (
              <>
                <span>
                  {offPaperFree === 1
                    ? t('1 viewport(s) now reach outside the paper and would be cut off when plotted.', '1 visningsvindue går nu ud over papiret og bliver skåret af ved plot.')
                    : trFmt('{v0} viewport(s) now reach outside the paper and would be cut off when plotted.', { v0: offPaperFree }, uiLang)}
                </span>
                <button type="button" className="mini-btn" style={{ flex: '0 0 auto' }} onClick={autoArrange}>
                  {t('Auto-arrange to fit', 'Auto-arrangér, så de passer')}
                </button>
              </>
            )}
            {offPaperLocked > 0 && (
              <span>
                {offPaperLocked === 1
                  ? t('1 locked viewport(s) reach outside the paper — untick Lock under Sheets & viewports to arrange them.', '1 visningsvindue med lås går ud over papiret — fjern fluebenet Lås under Ark og visningsvinduer for at arrangere dem.')
                  : trFmt('{v0} locked viewport(s) reach outside the paper — untick Lock under Sheets & viewports to arrange them.', { v0: offPaperLocked }, uiLang)}
              </span>
            )}
          </div>
        )}
        {arrangeMsg && (section === 'page' || section === 'sheets') && (
          <p className="prop-hint" role="status" data-testid="sheets-arrange-msg" style={{ margin: '0 0 8px' }}>{arrangeMsg}</p>
        )}
        {section === 'page' && !activeLayout && (
          <p>
            {t('This drawing has no sheets yet.', 'Tegningen har ingen ark endnu.')}{' '}
            <button type="button" className="mini-btn" onClick={() => setSection('sheets')}>{t('Add a sheet →', 'Tilføj et ark →')}</button>
          </p>
        )}
        {section === 'page' && activeLayout && (
          <div className="grid-2" data-testid="sheets-page-setup">
            <label>
              {t('Paper size', 'Papirformat')}
              <select value={activeLayout.paperSize} onChange={(e) => changePaperSize(e.target.value as PaperSizeName)}>
                {(Object.keys(PAPER_SIZES_MM) as PaperSizeName[]).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label>
              {t('Orientation', 'Retning')}
              <select value={activeLayout.orientation} onChange={(e) => updateLayout(activeLayout.id, (l) => ({ ...l, orientation: e.target.value as 'landscape' | 'portrait' }))}>
                <option value="landscape">{t('Landscape', 'Liggende')}</option>
                <option value="portrait">{t('Portrait', 'Stående')}</option>
              </select>
            </label>
            <label title={t('Used when the sheet has no viewports', 'Bruges, når arket ikke har visningsvinduer')}>
              {t('Scale when the whole model is shown', 'Målestok, når hele modellen vises')}
              <select value={activeLayout.scale} onChange={(e) => updateLayout(activeLayout.id, (l) => ({ ...l, scale: Number(e.target.value) }))}>
                {drawingScaleOptions(activeLayout.scale).map((sc) => (
                  <option key={sc} value={sc}>{scaleText(sc)}</option>
                ))}
              </select>
            </label>
            <label>
              {t('Margins', 'Margener')}
              <select
                data-testid="sheets-page-margin"
                value={activeLayout.pageMargin ?? 'standard'}
                onChange={(e) => updateLayout(activeLayout.id, (l) => ({ ...l, pageMargin: e.target.value as 'standard' | 'full' }))}
              >
                <option value="standard">{t('Standard (10 mm)', 'Standard (10 mm)')}</option>
                <option value="full">{t('Full page (0 mm)', 'Fuld side (0 mm)')}</option>
              </select>
            </label>
            <label className="check-inline">
              <input type="checkbox" checked={activeLayout.showTitleBlock} onChange={(e) => updateLayout(activeLayout.id, (l) => ({ ...l, showTitleBlock: e.target.checked }))} />
              {t('Title block', 'Tegningshoved')}
            </label>
            <label className="check-inline">
              <input
                type="checkbox"
                data-testid="sheets-page-border"
                disabled={activeLayout.pageMargin === 'full'}
                checked={sheetPrintsBorder(doc, activeLayout)}
                onChange={(e) => updateLayout(activeLayout.id, (l) => ({ ...l, showSheetBorder: e.target.checked }))}
              />
              {tr('Print sheet border')}
            </label>
            <label className="check-inline">
              <input type="checkbox" checked={activeLayout.monochrome} onChange={(e) => updateLayout(activeLayout.id, (l) => ({ ...l, monochrome: e.target.checked }))} />
              {t('Black & white', 'Sort/hvid')}
            </label>
            <label className="check-inline">
              <input type="checkbox" data-testid="sheets-fraction" disabled={!activeLayout.showTitleBlock}
                checked={!!activeLayout.sheetFraction}
                onChange={(e) => updateLayout(activeLayout.id, (l) => ({ ...l, sheetFraction: e.target.checked || undefined }))} />
              {trFmt('Sheet number ({number}/{total})', { number: doc.layouts.indexOf(activeLayout) + 1, total: doc.layouts.length }, uiLang)}
            </label>
            <label>
              {t('Title', 'Titel')}
              <CommitTextInput
                key={`title-${activeLayout.id}`}
                testId="sheets-title"
                focusOnOpen={initialTab === 'page:title'}
                placeholder={resolveSheetTitle(activeLayout, doc.name)}
                value={isStoredUserSheetTitle(activeLayout.title, activeLayout.autoTitle) ? activeLayout.title : ''}
                onCommit={(v) => updateLayout(activeLayout.id, (l) => ({ ...l, ...typedSheetTitle(v) }))}
              />
            </label>
            <label>
              {t('Drawing no.', 'Tegningsnr.')}
              <CommitTextInput key={`drawingNumber-${activeLayout.id}`} value={activeLayout.drawingNumber} onCommit={(v) => updateLayout(activeLayout.id, (l) => ({ ...l, drawingNumber: v }))} />
            </label>
            <label>
              {t('Revision', 'Revision')}
              <CommitTextInput key={`revision-${activeLayout.id}`} placeholder={t('e.g. A', 'fx A')} value={activeLayout.revision} onCommit={(v) => updateLayout(activeLayout.id, (l) => ({ ...l, revision: v }))} />
            </label>
            <label>
              {t('Drawn by', 'Tegnet af')}
              <CommitTextInput key={`author-${activeLayout.id}`} value={activeLayout.author} onCommit={(v) => updateLayout(activeLayout.id, (l) => ({ ...l, author: v }))} />
            </label>
            <label>
              {t('Material', 'Materiale')}
              <CommitTextInput
                key={`material-${activeLayout.id}`}
                testId="sheets-material"
                placeholder={t('e.g. S235JR, 3 mm', 'fx S235JR, 3 mm')}
                value={activeLayout.material ?? ''}
                onCommit={(v) => updateLayout(activeLayout.id, (l) => ({ ...l, material: v.trim() ? v : undefined }))}
              />
            </label>
            <p className="prop-hint span-2" style={{ margin: 0 }}>
              {t(
                'Printer and margins are chosen when you print the PDF. Pen colours and line thickness on paper are set in Plot Styles.',
                'Printer og margener vælges, når du udskriver PDF\'en. Pennefarver og stregtykkelse på papir sættes i Plot-stile.',
              )}{' '}
              {onRunCommand && (
                <button type="button" className="mini-btn" onClick={() => { onClose(); onRunCommand('PLOTSTYLE'); }}>
                  {t('Plot Styles (pen table) →', 'Plot-stile (pennetabel) →')}
                </button>
              )}
            </p>
          </div>
        )}

        {section === 'publish' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="sheets-publish">
            <div>
              <strong style={{ fontSize: 12 }}>{t('Sheets to include', 'Ark, der kommer med')}</strong>
              {publishDoc.layouts.map((l) => (
                <label key={l.id} className="check-inline" style={{ display: 'flex' }}>
                  <input
                    type="checkbox"
                    checked={publishIds.has(l.id)}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setPublishChoices((prev) => new Map(prev).set(l.id, checked));
                    }}
                  />
                  {formatSheetLabelWithPaper(modelOnly ? t('Whole model', 'Hele modellen') : l.name, l.paperSize)}
                  {!modelOnly && isUntouchedPublishSheet(l) && (
                    <span style={{ color: 'var(--text-dim)', marginLeft: 4 }}> {t('— default sheet', '— standardark')}</span>
                  )}
                </label>
              ))}
            </div>
            <label>
              {t('File name', 'Filnavn')}
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input type="text" style={{ flex: 1 }} value={publishName} onChange={(e) => setPublishName(e.target.value)} data-testid="sheets-publish-name" />
                .pdf
              </span>
            </label>
            <label className="check-inline">
              <input type="checkbox" checked={publishLayers} onChange={(e) => setPublishLayers(e.target.checked)} />
              {t('PDF layers — CAD layers can be switched on/off in the PDF reader', 'PDF-lag — CAD-lag kan slås til/fra i PDF-læseren')}
            </label>
            <label className="check-inline">
              <input
                type="checkbox"
                ref={titleBlockBoxRef}
                data-testid="sheets-publish-title-block"
                disabled={selectedSheets.length === 0}
                checked={selectedSheets.length > 0 && titleBlockCount === selectedSheets.length}
                onChange={(e) => setPublishTitleBlock(e.target.checked)}
              />
              {tr('Include Engineering Title Block')}
            </label>
            <label className="check-inline">
              <input
                type="checkbox"
                ref={borderBoxRef}
                data-testid="sheets-publish-border"
                disabled={borderSheets.length === 0}
                checked={borderSheets.length > 0 && borderCount === borderSheets.length}
                onChange={(e) => setPublishBorder(e.target.checked)}
              />
              {tr('Print sheet border')}
            </label>
            {selectedSheets.length === 1 ? (
              <OwnTitleBlockHint finding={ownTitleOf(selectedSheets[0])} on={titleBlockOn(selectedSheets[0])} testId="sheets-publish-own-title-block" />
            ) : ownTitleSheets.length > 0 && (
              <span className="prop-hint" role="status" data-testid="sheets-publish-own-title-block">
                {ownTitleSheets.some(titleBlockOn)
                  ? tr("Desk2D's title block will be printed over the sheet's own content.")
                  : tr("Sheets that already have their own title block are printed without Desk2D's.")}
              </span>
            )}
            {publishUntouchedLeftOut > 0 && (
              <span className="prop-hint" role="status" data-testid="sheets-publish-untouched">
                {untouchedSheetsLeftOutText(publishUntouchedLeftOut, uiLang)}
              </span>
            )}
            {publishBwSheets > 0 && publishBwSheets < selectedSheets.length && (
              <span className="prop-hint" role="status" data-testid="sheets-publish-mixed-colour">
                {mixedMonochromeText(publishBwSheets, selectedSheets.length, 'publish', uiLang)}
              </span>
            )}
            <NestExportChoice info={nestInfo} uiLang={uiLang} sheetsOnly={nestSheetsOnly} onChange={setNestSheetsOnly} name="publish-nest" />
            {publishDims.length > 0 && (
              <div className="prop-hint publish-dim-check" role="status" data-testid="sheets-publish-dim-check" style={{ margin: 0 }}>
                <span style={{ color: 'var(--amber)' }}>
                  {'⚠ ' + trFmt('Dimensions are hard to read on {count} of {total} sheets:', { count: publishDims.length, total: selectedSheets.length }, uiLang)}
                </span>
                <ul style={{ margin: '2px 0', paddingLeft: 18 }}>
                  {publishDims.slice(0, PUBLISH_DIM_LINES).map((c) => publishDimLine(c))}
                </ul>
                {publishDims.length > PUBLISH_DIM_LINES && (
                  <details data-testid="sheets-publish-dim-more">
                    <summary>{trFmt('+{count} more sheets', { count: publishDims.length - PUBLISH_DIM_LINES }, uiLang)}</summary>
                    <ul style={{ margin: '2px 0', paddingLeft: 18 }}>{publishDims.slice(PUBLISH_DIM_LINES).map((c) => publishDimLine(c))}</ul>
                  </details>
                )}
                <span>{tr('The PDF can still be saved. Plot shows what can be fixed on each sheet.')}</span>
              </div>
            )}
            {publishPrintsNothing && (
              <p className="prop-hint" role="alert" data-testid="sheets-publish-nothing" style={{ color: 'var(--amber)', margin: 0 }}>
                {'⚠ ' + nothingToPrintText(uiLang)}{' '}
                {onRunCommand && (
                  <button type="button" className="mini-btn accent" data-testid="sheets-publish-open-layers" onClick={() => { onClose(); onRunCommand('LAYER'); }}>
                    {openLayersLabel(uiLang)}
                  </button>
                )}
              </p>
            )}
            {publishResult && <p className="prop-hint" role="status" style={{ color: 'var(--green)', margin: 0 }}>{publishResult}</p>}
            {onRunCommand && (
              <p className="prop-hint" style={{ margin: 0 }}>
                {t('Several drawings in one PDF?', 'Flere tegninger i én PDF?')}{' '}
                <button type="button" className="mini-btn" onClick={() => { onClose(); onRunCommand('SHEETSET'); }}>
                  {t('Sheet Set →', 'Tegningssæt →')}
                </button>
              </p>
            )}
          </div>
        )}
      </div>
      <div className="modal-footer">
        {onRunCommand && (
          <button type="button" className="btn-secondary" data-testid="sheets-index"
            onClick={() => {
              if (activeLayout && activeLayout.id !== doc.activeSpace) {
                onCommitDoc(d => ({ ...d, activeSpace: activeLayout.id }), false);
              }
              onClose();
              onRunCommand('SHEETSET');
            }}>
            {t('Sheet index →', 'Tegningsliste →')}
          </button>
        )}
        {section === 'publish' && (
          <PdfExportButton
            source={sourceDoc} lang={uiLang} data-testid="sheets-publish-btn"
            disabled={selectedSheetIds.length === 0 || publishPrintsNothing} onExport={publish}
          >
            {trFmt(selectedSheetIds.length === 1 ? 'Publish {v0} sheet to PDF' : 'Publish {v0} sheets to PDF', { v0: selectedSheetIds.length }, uiLang)}
          </PdfExportButton>
        )}
        <button type="button" className="btn-secondary" onClick={onClose}>{t('Close', 'Luk')}</button>
      </div>
    </>
  );
};
