import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
import {
  AppLanguage,
  BLANK_DRAWING_TEMPLATES,
  defaultBatchExportFileName,
  DefaultDrawingFormat,
  DrawingTemplateId,
  mixedMonochromeText,
  nothingToPrintInDrawingsText,
  openLayersLabel,
  PAPER_SIZES_MM,
  PaperSizeName,
  SAMPLE_DRAWING_TEMPLATES,
  sheetsPrintNothingText,
  untouchedSheetsLeftOutText,
} from '@core/index';
import {
  BATCH_PDF_DEFAULTS,
  batchPdfPrintsNothing,
  batchPdfSheetCount,
  BatchExportFormat,
  BatchPdfConfig,
  deduplicateBatchFileNames,
  planBatchPdf,
  sanitizeDrawingBaseName,
  SaveAsFormat,
  supportsSaveToDirectoryPicker,
  type SvgFileOptions,
} from '@export/index';
import { useUiI18n } from './UiLanguageContext';
import { trFmt } from '@core/i18n';
import { PdfExportButton } from './PdfExportButton';
import { SvgPurposeChoice, svgCutBlocked, useRememberedSvgChoice, type SvgTextCount } from './SvgPurposeChoice';
import type { BatchSource } from './batchSelection';
import { buildSaveAsDxfDialogNotice } from '@export/exportFeedback';

export interface FileTabSummary {
  readonly tabId: string;
  readonly index: number;
  readonly docName: string;
  readonly displayFileName: string;
  readonly entityCount: number;
  readonly layoutCount: number;
  readonly dirty: boolean;
  readonly beditBlockName?: string | null;
}

export interface FileMenuActions {
  onNewBlank: () => void;
  onNewFromTemplate?: (id: DrawingTemplateId) => void;
  onOpenTemplateFile?: () => void;
  /** The template the start-drawing choice opens; marked in the templates list. */
  startTemplateId?: DrawingTemplateId | null;
  onOpenFiles: () => void;
  onRestoreAutosave?: () => void;
  onDrawingVersions?: () => void;
  hasAutosave: boolean;
  onSave: () => void;
  onOpenSaveAs: () => void;
  onSaveAll: () => void;
  onSaveAllToFolder: () => void;
  onSaveTemplate: () => void;
  onOpenPlot: () => void;
  onOpenBatchPdf: () => void;
  onOpenBatchExport: () => void;
  onOpenSplitParts?: () => void;
  onExportDwg: () => void;
  onExportDxf: () => void;
  onExportSvg: () => void;
  onExportPng: () => void;
  onExportETransmit: () => void;
  /** Connect a local AI agent (only passed in builds with MCP support). */
  onOpenAgentConnect?: () => void;
  onOpenRename: () => void;
  onDuplicateTab: () => void;
  onCloseActiveTab: () => void;
  onCloseOtherTabs: () => void;
  onCloseSavedTabs: () => void;
  onCloseAllTabs: () => void;
  /** Recent Drawings under Open (browser edition; renders nothing while the list is empty). */
  renderRecent?: (close: () => void) => React.ReactNode;
  /** The user's own templates under New from Template (browser edition). */
  renderMyTemplates?: (close: () => void) => React.ReactNode;
}

const COMPILE_ENABLE_MCP = typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true;

export interface FileMenuDropdownProps extends FileMenuActions {
  open: boolean;
  defaultTemplatesOpen?: boolean;
  anchorRect: DOMRect | null;
  onClose: () => void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  uiLang?: AppLanguage;
  activeSaveFormat: DefaultDrawingFormat;
  tabCount: number;
  dirtyTabCount: number;
  closableSavedTabCount: number;
}

/* ---------- KEYBOARD IN MENUS ---------- */

// A menu opened with the keyboard (Enter or Space on its button) moves focus to its first item; one opened with the
// mouse leaves focus where it is. The last input kind decides, so no caller has to pass it along.
let lastInputWasKeyboard = false;
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', () => { lastInputWasKeyboard = true; }, true);
  window.addEventListener('pointerdown', () => { lastInputWasKeyboard = false; }, true);
}

/** The enabled items of exactly this menu level (not those of a submenu rendered inside it). */
function levelItems(menu: HTMLElement | null): HTMLElement[] {
  if (!menu) return [];
  return Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).filter(
    (el) => !(el as HTMLButtonElement).disabled && el.closest('[role="menu"]') === menu,
  );
}

function focusItem(el: HTMLElement | undefined) {
  el?.focus({ preventScroll: false });
}

/** Arrow keys, Home and End move between the items of `menu`. Returns true when the key was used. */
function moveInMenu(menu: HTMLElement | null, key: string): boolean {
  const items = levelItems(menu);
  if (!items.length) return false;
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (key === 'ArrowDown') focusItem(items[at < 0 ? 0 : (at + 1) % items.length]);
  else if (key === 'ArrowUp') focusItem(items[at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length]);
  else if (key === 'Home') focusItem(items[0]);
  else if (key === 'End') focusItem(items[items.length - 1]);
  else return false;
  return true;
}

/* ---------- TEMPLATE LIST (SHARED BY + ▾ AND FILE → NEW FROM TEMPLATE) ---------- */

interface TemplateMenuEntriesProps {
  /** data-testid prefix of each item: `${testIdPrefix}-${template id}` and `${testIdPrefix}-open-file`. */
  testIdPrefix: string;
  /** The template the start-drawing choice opens; marked the same way in every template menu. */
  startTemplateId?: DrawingTemplateId | null;
  onSelect: (id: DrawingTemplateId) => void;
  onOpenTemplateFile?: () => void;
  /** The user's own recent templates (My templates), shown in both menus alike. */
  myTemplates?: React.ReactNode;
}

/**
 * The one list of templates. + ▾ next to the tabs and File → New from Template both render it, so they show the
 * same names, descriptions, order and mark.
 */
const TemplateMenuEntries: React.FC<TemplateMenuEntriesProps> = ({ testIdPrefix, startTemplateId, onSelect, onOpenTemplateFile, myTemplates }) => {
  const { tr } = useUiI18n();
  const item = (tpl: (typeof BLANK_DRAWING_TEMPLATES)[number]) => {
    const isStart = tpl.id === startTemplateId;
    return (
      <button
        key={tpl.id}
        type="button"
        role="menuitem"
        className={`template-menu-item${isStart ? ' is-start' : ''}`}
        data-testid={`${testIdPrefix}-${tpl.id}`}
        onClick={() => onSelect(tpl.id)}
      >
        <span className="file-menu-item-label">
          {tr(tpl.label)}
          {isStart && (
            <span className="template-menu-item-mark" data-testid="template-start-mark">
              {' '}✓ {tr('At startup')}
            </span>
          )}
        </span>
        <span className="template-menu-item-desc">{tr(tpl.description)}</span>
      </button>
    );
  };
  return (
    <>
      <div className="file-menu-section-label">{tr("Blank Templates")}</div>
      {BLANK_DRAWING_TEMPLATES.map(item)}
      <div className="ctx-sep" />
      <div className="file-menu-section-label">{tr("Sample Drawings")}</div>
      {SAMPLE_DRAWING_TEMPLATES.map(item)}
      {myTemplates}
      {onOpenTemplateFile && (
        <>
          <div className="ctx-sep" />
          <button type="button" role="menuitem" data-testid={`${testIdPrefix}-open-file`} onClick={onOpenTemplateFile}>
            <span className="file-menu-item-label">{tr("Open Template File (.dwt / .f2dt)…")}</span>
          </button>
        </>
      )}
    </>
  );
};

function clampMenuPos(
  rect: DOMRect | null,
  menuWidth: number,
  menuMaxHeight: number,
  alignRight = false,
): { top: number; left: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  if (!rect) return { top: 38, left: 10 };
  let left = alignRight ? rect.right - menuWidth : rect.left;
  left = Math.max(8, Math.min(left, vw - menuWidth - 8));
  let top = rect.bottom + 4;
  if (top + Math.min(menuMaxHeight, 440) > vh - 8 && rect.top > 240) {
    top = Math.max(8, rect.top - Math.min(menuMaxHeight, 440) - 4);
  }
  return { top, left };
}

export const FileMenuDropdown: React.FC<FileMenuDropdownProps> = ({
  open,
  defaultTemplatesOpen = false,
  anchorRect,
  onClose,
  returnFocusRef,
  uiLang = 'en',
  activeSaveFormat,
  tabCount,
  dirtyTabCount,
  closableSavedTabCount,
  ...actions
}) => {
  const { tr } = useUiI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const templatesBtnRef = useRef<HTMLButtonElement>(null);
  const [templatesOpen, setTemplatesOpen] = useState(defaultTemplatesOpen);
  const [flyoutPos, setFlyoutPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  /** Focus the flyout's first item once it is shown (opened with the keyboard). */
  const focusFlyoutRef = useRef(false);
  const da = uiLang === 'da';
  const canPickFolder = useMemo(() => supportsSaveToDirectoryPicker(), []);

  useEffect(() => {
    if (!open) setTemplatesOpen(defaultTemplatesOpen);
  }, [open, defaultTemplatesOpen]);

  // Opened with the keyboard: start on the first item, like any menu.
  useEffect(() => {
    if (open && lastInputWasKeyboard) focusItem(levelItems(menuRef.current)[0]);
  }, [open]);

  // The templates open as a flyout beside the File menu, so the menu itself never grows and every item of both
  // stays on screen (1366×768 in all 13 languages). Placed beside the button, moved up or to the left to fit.
  useIsomorphicLayoutEffect(() => {
    if (!open || !templatesOpen) {
      setFlyoutPos(null);
      return;
    }
    const btn = templatesBtnRef.current?.getBoundingClientRect();
    const menu = menuRef.current?.getBoundingClientRect();
    const fly = flyoutRef.current;
    if (!btn || !menu || !fly) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = fly.offsetWidth || 316;
    const maxHeight = Math.max(160, vh - 16);
    const height = Math.min(fly.scrollHeight, maxHeight);
    let left = menu.right - 2;
    if (left + width > vw - 8) left = Math.max(8, menu.left - width + 2);
    const top = Math.max(8, Math.min(btn.top - 6, vh - 8 - height));
    setFlyoutPos((prev) =>
      prev && prev.top === top && prev.left === left && prev.maxHeight === maxHeight ? prev : { top, left, maxHeight },
    );
  });

  useEffect(() => {
    if (!flyoutPos || !focusFlyoutRef.current) return;
    focusFlyoutRef.current = false;
    focusItem(levelItems(flyoutRef.current)[0]);
  }, [flyoutPos]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (menuRef.current?.contains(target) || flyoutRef.current?.contains(target)) return;
      if (target?.closest('[data-testid="ribbon-file-menu"]')) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const inFlyout = Boolean(flyoutRef.current?.contains(document.activeElement));
      const used = (fn: () => void) => {
        e.preventDefault();
        e.stopPropagation();
        fn();
      };
      if (e.key === 'Escape') {
        if (inFlyout) {
          used(() => {
            setTemplatesOpen(false);
            templatesBtnRef.current?.focus();
          });
          return;
        }
        const wasInMenu = Boolean(menuRef.current?.contains(document.activeElement));
        used(onClose);
        if (wasInMenu) returnFocusRef?.current?.focus({ preventScroll: true });
        return;
      }
      // F1 opens Help on top: close the menu so it does not cover Help (the key still reaches Help).
      if (e.key === 'F1') {
        onClose();
        return;
      }
      if (inFlyout && e.key === 'ArrowLeft') {
        used(() => {
          setTemplatesOpen(false);
          templatesBtnRef.current?.focus();
        });
        return;
      }
      if (!inFlyout && e.key === 'ArrowRight' && document.activeElement === templatesBtnRef.current) {
        used(() => {
          focusFlyoutRef.current = true;
          if (templatesOpen) focusItem(levelItems(flyoutRef.current)[0]);
          else setTemplatesOpen(true);
        });
        return;
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        used(() => moveInMenu(inFlyout ? flyoutRef.current : menuRef.current, e.key));
      }
    };
    const onResize = () => onClose();
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, onClose, templatesOpen, returnFocusRef]);

  if (!open) return null;

  const pos = clampMenuPos(anchorRect, 316, 560, false);
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };

  const saveAllBadge =
    dirtyTabCount > 0 ? `${dirtyTabCount}* / ${tabCount}` : `${tabCount}`;

  // Hovering another item of the File menu closes the templates flyout, like any menu.
  const closeFlyoutOnHover = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!templatesOpen) return;
    const item = (e.target as HTMLElement).closest('[role="menuitem"]');
    if (item && item !== templatesBtnRef.current && item.closest('[role="menu"]') === menuRef.current) setTemplatesOpen(false);
  };

  return (
    <>
    <div
      ref={menuRef}
      className="cad-file-menu"
      data-testid="file-menu-dropdown"
      role="menu"
      aria-label={tr("File Actions")}
      style={{ top: pos.top, left: pos.left }}
      onMouseOver={closeFlyoutOnHover}
    >
      <div className="file-menu-section-label">{tr("New & Open")}</div>
      <button type="button" role="menuitem" data-testid="file-menu-new" data-help-cmd="NEW" onClick={run(actions.onNewBlank)}>
        <span className="file-menu-item-label">{tr("New Blank Drawing")}</span>
        <span className="file-menu-shortcut">Ctrl+N</span>
      </button>
      {actions.onNewFromTemplate && (
        <button
          ref={templatesBtnRef}
          type="button"
          role="menuitem"
          data-testid="file-menu-new-from-template"
          className={templatesOpen ? 'is-open' : undefined}
          aria-haspopup="menu"
          aria-expanded={templatesOpen}
          onMouseEnter={() => setTemplatesOpen(true)}
          onClick={() => {
            if (lastInputWasKeyboard) {
              if (templatesOpen) focusItem(levelItems(flyoutRef.current)[0]);
              else focusFlyoutRef.current = true;
            }
            setTemplatesOpen(true);
          }}
        >
          <span className="file-menu-item-label">{tr("New from Template")}</span>
          <span className="file-menu-shortcut" aria-hidden="true">▸</span>
        </button>
      )}
      <button type="button" role="menuitem" data-testid="file-menu-open" data-help-cmd="OPEN" onClick={run(actions.onOpenFiles)}>
        <span className="file-menu-item-label">{tr("Open Files… (Multi-select)")}</span>
        <span className="file-menu-shortcut">Ctrl+O</span>
      </button>
      {actions.renderRecent?.(onClose)}
      {actions.onDrawingVersions && (
        <button type="button" role="menuitem" data-testid="file-menu-versions" data-help-cmd="VERSIONS" onClick={run(actions.onDrawingVersions)}>
          <span className="file-menu-item-label">{tr("Restore previous version…")}</span>
        </button>
      )}
      {actions.hasAutosave && actions.onRestoreAutosave && (
        <button type="button" role="menuitem" data-testid="file-menu-restore-autosave" data-help-cmd="AUTOSAVERESTORE" onClick={run(actions.onRestoreAutosave)}>
          <span className="file-menu-item-label">{tr("Restore Autosave")}</span>
          <span className="file-menu-shortcut">↺</span>
        </button>
      )}

      <div className="ctx-sep" />
      <div className="file-menu-section-label">{tr("Save")}</div>
      <button type="button" role="menuitem" data-testid="file-menu-save" data-help-cmd="SAVE" onClick={run(actions.onSave)}>
        <span className="file-menu-item-label">
          {trFmt("Save (.{v0})", { v0: activeSaveFormat }, uiLang)}
        </span>
        <span className="file-menu-shortcut">Ctrl+S</span>
      </button>
      <button type="button" role="menuitem" data-testid="file-menu-save-as" data-help-cmd="SAVEAS" onClick={run(actions.onOpenSaveAs)}>
        <span className="file-menu-item-label">{tr("Save As…")}</span>
        <span className="file-menu-shortcut">Ctrl+Shift+S</span>
      </button>
      <button type="button" role="menuitem" data-testid="file-menu-save-all" data-help-cmd="SAVEALL" onClick={run(actions.onSaveAll)}>
        <span className="file-menu-item-label">
          {trFmt("Save All ({v0})", { v0: saveAllBadge }, uiLang)}
        </span>
        <span className="file-menu-shortcut">Ctrl+Alt+S</span>
      </button>
      {canPickFolder && (
        <button
          type="button"
          role="menuitem"
          data-testid="file-menu-save-all-folder" data-help-cmd="SAVEALLFOLDER"
          onClick={run(actions.onSaveAllToFolder)}
        >
          <span className="file-menu-item-label">
            {tr("Save All to Folder…")}
          </span>
          <span className="file-menu-shortcut">DIR</span>
        </button>
      )}
      <button type="button" role="menuitem" data-testid="file-menu-save-template" data-help-cmd="TEMPLATE" onClick={run(actions.onSaveTemplate)}>
        <span className="file-menu-item-label">{tr("Save as Template (.dwt)")}</span>
        <span className="file-menu-shortcut">.DWT</span>
      </button>

      <div className="ctx-sep" />
      <div className="file-menu-section-label">{tr("Export & Batch")}</div>
      <button type="button" role="menuitem" data-testid="file-menu-plot" data-help-cmd="PLOT" onClick={run(actions.onOpenPlot)}>
        <span className="file-menu-item-label">{tr("Plot / Export PDF…")}</span>
        <span className="file-menu-shortcut">Ctrl+P</span>
      </button>
      <button type="button" role="menuitem" data-testid="file-menu-export-all-pdf" data-help-cmd="EXPORTALLPDF" onClick={run(actions.onOpenBatchPdf)}>
        <span className="file-menu-item-label">
          {trFmt("Export All as PDF… ({v0})", { v0: tabCount }, uiLang)}
        </span>
        <span className="file-menu-shortcut">PDF</span>
      </button>
      <button type="button" role="menuitem" data-testid="file-menu-batch-export" data-help-cmd="BATCHEXPORT" onClick={run(actions.onOpenBatchExport)}>
        <span className="file-menu-item-label">
          {tr("Batch Export All (DWG/DXF/SVG/F2D)…")}
        </span>
        <span className="file-menu-shortcut">ZIP</span>
      </button>
      {actions.onOpenSplitParts && (
        <button type="button" role="menuitem" data-testid="file-menu-split-parts" data-help-cmd="SPLITPARTS" onClick={run(actions.onOpenSplitParts)}>
          <span className="file-menu-item-label">
            {tr("Split Parts to Individual Files…")}
          </span>
          <span className="file-menu-shortcut">SPLIT</span>
        </button>
      )}
      <div className="file-menu-inline-row" role="group" aria-label={tr("Quick export active drawing")}>
        <button type="button" role="menuitem" data-help-cmd="DWGOUT" onClick={run(actions.onExportDwg)} title={tr("Export active drawing as binary .dwg")}>
          DWG
        </button>
        <button type="button" role="menuitem" data-help-cmd="DXFOUT" onClick={run(actions.onExportDxf)} title={tr("Export active drawing as ASCII .dxf")}>
          DXF
        </button>
        <button type="button" role="menuitem" data-help-cmd="SVGOUT" onClick={run(actions.onExportSvg)} title={tr("Export active drawing as vector .svg")}>
          SVG
        </button>
        <button type="button" role="menuitem" data-help-cmd="PNG" onClick={run(actions.onExportPng)} title={tr("Export viewport snapshot as .png")}>
          PNG
        </button>
        <button type="button" role="menuitem" data-help-cmd="ETRANSMIT" onClick={run(actions.onExportETransmit)} title={tr("Package DWG + DXF + F2D + manifest (.zip)")}>
          eTransmit
        </button>
      </div>

      <div className="ctx-sep" />
      <div className="file-menu-section-label">{tr("Drawing & Tabs")}</div>
      <button type="button" role="menuitem" data-testid="file-menu-rename" data-help-cmd="RENAMEDWG" onClick={run(actions.onOpenRename)}>
        <span className="file-menu-item-label">{tr("Rename Drawing…")}</span>
        <span className="file-menu-shortcut">REN</span>
      </button>
      <button type="button" role="menuitem" data-testid="file-menu-duplicate" data-help-cmd="DUPLICATETAB" onClick={run(actions.onDuplicateTab)}>
        <span className="file-menu-item-label">{tr("Duplicate Drawing Tab")}</span>
        <span className="file-menu-shortcut">DUPLICATETAB</span>
      </button>

      {COMPILE_ENABLE_MCP && actions.onOpenAgentConnect && (
        <>
          <div className="ctx-sep" />
          <button type="button" role="menuitem" data-testid="file-menu-agent-connect" data-help-cmd="AICONNECT" onClick={run(actions.onOpenAgentConnect)}>
            <span className="file-menu-item-label">{tr("Connect AI Agent…")}</span>
            <span className="file-menu-shortcut">MCP</span>
          </button>
        </>
      )}

      <div className="ctx-sep" />
      <div className="file-menu-section-label">{tr("Close")}</div>
      <button type="button" role="menuitem" data-testid="file-menu-close" data-help-cmd="CLOSE" onClick={run(actions.onCloseActiveTab)}>
        <span className="file-menu-item-label">{tr("Close Tab")}</span>
        <span className="file-menu-shortcut">{tr("CLOSE")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="file-menu-close-others" data-help-cmd="CLOSEOTHERS"
        disabled={tabCount <= 1}
        onClick={run(actions.onCloseOtherTabs)}
      >
        <span className="file-menu-item-label">{tr("Close Other Tabs")}</span>
        <span className="file-menu-shortcut">{tabCount > 1 ? `${tabCount - 1}` : ''}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="file-menu-close-saved" data-help-cmd="CLOSESAVED"
        disabled={closableSavedTabCount === 0}
        onClick={run(actions.onCloseSavedTabs)}
      >
        <span className="file-menu-item-label">{tr("Close Saved Tabs")}</span>
        <span className="file-menu-shortcut">{closableSavedTabCount > 0 ? `${closableSavedTabCount}` : ''}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="file-menu-close-all" data-help-cmd="CLOSEALL"
        className="danger"
        onClick={run(actions.onCloseAllTabs)}
      >
        <span className="file-menu-item-label">{trFmt("Close All Tabs ({v0})", { v0: tabCount }, uiLang)}</span>
        <span className="file-menu-shortcut">{da ? 'LUK ALLE' : 'CLOSEALL'}</span>
      </button>
    </div>
    {actions.onNewFromTemplate && templatesOpen && (
      <div
        ref={flyoutRef}
        className="cad-file-menu cad-template-menu file-menu-flyout"
        data-testid="file-menu-templates-list"
        role="menu"
        aria-label={tr("New from Template")}
        style={flyoutPos
          ? { top: flyoutPos.top, left: flyoutPos.left, maxHeight: flyoutPos.maxHeight }
          : { top: 0, left: 0, visibility: 'hidden' }}
      >
        <TemplateMenuEntries
          testIdPrefix="file-menu-template"
          startTemplateId={actions.startTemplateId}
          onSelect={(id) => {
            onClose();
            actions.onNewFromTemplate?.(id);
          }}
          onOpenTemplateFile={actions.onOpenTemplateFile ? run(actions.onOpenTemplateFile) : undefined}
          myTemplates={actions.renderMyTemplates?.(onClose)}
        />
      </div>
    )}
    </>
  );
};

/* ---------- NEW FROM TEMPLATE MENU (NEXT TO + TAB BUTTON) ---------- */

export interface NewTemplateMenuProps {
  open: boolean;
  anchorRect: DOMRect | null;
  position: { x: number; y: number } | null;
  uiLang?: AppLanguage;
  onClose: () => void;
  onSelectTemplate: (id: DrawingTemplateId) => void;
  onOpenTemplateFile: () => void;
  /** The template the start-drawing choice opens; marked like in File → New from Template. */
  startTemplateId?: DrawingTemplateId | null;
  /** My templates, the same list File → New from Template shows. */
  renderMyTemplates?: (close: () => void) => React.ReactNode;
}

export const NewTemplateMenu: React.FC<NewTemplateMenuProps> = ({
  open,
  anchorRect,
  position,
  onClose,
  onSelectTemplate,
  onOpenTemplateFile,
  startTemplateId,
  renderMyTemplates,
}) => {
  const { tr } = useUiI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  /** The menu's measured height, once shown. */
  const [shift, setShift] = useState<number | null>(null);

  useIsomorphicLayoutEffect(() => {
    const h = open ? menuRef.current?.offsetHeight ?? null : null;
    setShift((prev) => (prev === h ? prev : h));
  });

  useEffect(() => {
    if (open && lastInputWasKeyboard) focusItem(levelItems(menuRef.current)[0]);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (menuRef.current?.contains(target)) return;
      if (target?.closest('[data-testid="tabs-new-template-menu"]')) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const wasInMenu = Boolean(menuRef.current?.contains(document.activeElement));
        onClose();
        if (wasInMenu) document.querySelector<HTMLElement>('[data-testid="tabs-new-template-menu"]')?.focus();
        return;
      }
      if (e.key === 'F1') onClose();
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        moveInMenu(menuRef.current, e.key);
      }
    };
    const onResize = () => onClose();
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, onClose]);

  if (!open) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const menuWidth = Math.min(316, vw - 16);
  const pos = position
    ? {
        left: Math.max(8, Math.min(position.x, vw - menuWidth - 8)),
        top: Math.max(8, Math.min(position.y, vh - 360)),
      }
    : clampMenuPos(anchorRect, menuWidth, 380, false);

  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  // Measured: a taller list (longer words in some languages) moves up so its last item stays on screen.
  const top = shift !== null ? Math.max(8, Math.min(pos.top, vh - 8 - shift)) : pos.top;

  return (
    <div
      ref={menuRef}
      className="cad-file-menu cad-template-menu"
      data-testid="new-template-menu"
      role="menu"
      aria-label={tr("New from Template")}
      style={{ top, left: pos.left, width: menuWidth, maxHeight: vh - 16 }}
    >
      <TemplateMenuEntries
        testIdPrefix="new-template"
        startTemplateId={startTemplateId}
        onSelect={(id) => run(() => onSelectTemplate(id))()}
        onOpenTemplateFile={run(onOpenTemplateFile)}
        myTemplates={renderMyTemplates?.(onClose)}
      />
    </div>
  );
};

/* ---------- TAB CONTEXT & OVERFLOW MENU ---------- */

export interface TabActionMenuProps {
  open: boolean;
  position: { x: number; y: number } | null;
  anchorRect?: DOMRect | null;
  targetTab: FileTabSummary | null;
  tabCount: number;
  dirtyTabCount: number;
  closableSavedTabCount: number;
  uiLang?: AppLanguage;
  onClose: () => void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onSaveTab: (tabIdx: number) => void;
  onSaveAsTab: (tabIdx: number) => void;
  onExportPdfTab: (tabIdx: number) => void;
  onRenameTab: (tabIdx: number) => void;
  onDuplicateTab: (tabIdx: number) => void;
  onCloseTab: (tabIdx: number) => void;
  onCloseOtherTabs: (keepIdx: number) => void;
  onCloseSavedTabs: () => void;
  onCloseAllTabs: () => void;
  onSaveAll: () => void;
  onOpenBatchPdf: () => void;
  onOpenBatchExport: () => void;
}

export const TabActionMenu: React.FC<TabActionMenuProps> = ({
  open,
  position,
  anchorRect,
  targetTab,
  tabCount,
  dirtyTabCount,
  closableSavedTabCount,
  uiLang = 'en',
  onClose,
  returnFocusRef,
  onSaveTab,
  onSaveAsTab,
  onExportPdfTab,
  onRenameTab,
  onDuplicateTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseSavedTabs,
  onCloseAllTabs,
  onSaveAll,
  onOpenBatchPdf,
  onOpenBatchExport,
}) => {
  const { tr } = useUiI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const da = uiLang === 'da';

  useEffect(() => {
    if (!open) return;
    const getItems = () =>
      Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? []);
    const raf = requestAnimationFrame(() => {
      getItems()[0]?.focus({ preventScroll: true });
    });
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (menuRef.current?.contains(target)) return;
      if (target?.closest('[data-testid="tabs-actions-menu"]')) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        requestAnimationFrame(() => returnFocusRef?.current?.focus({ preventScroll: true }));
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        const items = getItems();
        if (items.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        const cur = items.indexOf(document.activeElement as HTMLButtonElement);
        let nextIdx = 0;
        if (e.key === 'ArrowDown') nextIdx = cur >= 0 ? (cur + 1) % items.length : 0;
        else if (e.key === 'ArrowUp') nextIdx = cur >= 0 ? (cur - 1 + items.length) % items.length : items.length - 1;
        else if (e.key === 'End') nextIdx = items.length - 1;
        items[nextIdx]?.focus({ preventScroll: true });
      }
    };
    const onResize = () => onClose();
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, onClose, returnFocusRef]);

  if (!open) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const menuWidth = 235;
  let pos: { top: number; left: number };
  if (position) {
    pos = {
      left: Math.max(8, Math.min(position.x, vw - menuWidth - 8)),
      top: Math.max(8, Math.min(position.y, vh - 320)),
    };
  } else {
    pos = clampMenuPos(anchorRect ?? null, menuWidth, 340, true);
  }

  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };

  return (
    <div
      ref={menuRef}
      className="cad-file-menu cad-tab-menu"
      data-testid="tab-action-menu"
      role="menu"
      style={{ top: pos.top, left: pos.left, width: menuWidth }}
    >
      {targetTab && (
        <>
          <div className="file-menu-section-label" title={targetTab.displayFileName}>
            {targetTab.displayFileName}
          </div>
          <button type="button" role="menuitem" onClick={run(() => onSaveTab(targetTab.index))}>
            <span className="file-menu-item-label">{tr("Save Tab")}</span>
            <span className="file-menu-shortcut">Ctrl+S</span>
          </button>
          <button type="button" role="menuitem" onClick={run(() => onSaveAsTab(targetTab.index))}>
            <span className="file-menu-item-label">{tr("Save As…")}</span>
          </button>
          <button type="button" role="menuitem" onClick={run(() => onExportPdfTab(targetTab.index))}>
            <span className="file-menu-item-label">{tr("Export PDF…")}</span>
          </button>
          <button type="button" role="menuitem" onClick={run(() => onRenameTab(targetTab.index))}>
            <span className="file-menu-item-label">{tr("Rename…")}</span>
          </button>
          <button type="button" role="menuitem" onClick={run(() => onDuplicateTab(targetTab.index))}>
            <span className="file-menu-item-label">{tr("Duplicate Tab")}</span>
          </button>
          <div className="ctx-sep" />
        </>
      )}

      <div className="file-menu-section-label">{tr("All Tabs")}</div>
      <button type="button" role="menuitem" onClick={run(onSaveAll)}>
        <span className="file-menu-item-label">
          {trFmt("Save All ({v0})", { v0: dirtyTabCount > 0 ? `${dirtyTabCount}*` : tabCount }, uiLang)}
        </span>
        <span className="file-menu-shortcut">ZIP</span>
      </button>
      <button type="button" role="menuitem" onClick={run(onOpenBatchPdf)}>
        <span className="file-menu-item-label">{tr("Export All as PDF…")}</span>
        <span className="file-menu-shortcut">PDF</span>
      </button>
      <button type="button" role="menuitem" onClick={run(onOpenBatchExport)}>
        <span className="file-menu-item-label">{tr("Batch Export All…")}</span>
        <span className="file-menu-shortcut">ZIP</span>
      </button>

      <div className="ctx-sep" />
      {targetTab && (
        <button type="button" role="menuitem" onClick={run(() => onCloseTab(targetTab.index))}>
          <span className="file-menu-item-label">{tr("Close Tab")}</span>
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        disabled={tabCount <= 1}
        onClick={run(() => onCloseOtherTabs(targetTab ? targetTab.index : -1))}
      >
        <span className="file-menu-item-label">{tr("Close Other Tabs")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={closableSavedTabCount === 0}
        onClick={run(onCloseSavedTabs)}
      >
        <span className="file-menu-item-label">{tr("Close Saved Tabs")}</span>
      </button>
      <button type="button" role="menuitem" className="danger" onClick={run(onCloseAllTabs)}>
        <span className="file-menu-item-label">{tr("Close All Tabs")}</span>
      </button>
    </div>
  );
};

/* ---------- SAVE AS DIALOG ---------- */

export interface SaveAsDialogProps {
  open: boolean;
  dxfArrayNotice?: string;
  desktop?: boolean;
  initialName: string;
  initialFormat: DefaultDrawingFormat;
  /** Current tab filename (e.g. `Plan.f2d`) shown in the .f2d → DXF binding notice. */
  currentTabFileName?: string;
  beditBlockName?: string | null;
  uiLang?: AppLanguage;
  /** Why the last save failed (shown inside the dialog, which stays open so another format or name can be chosen). */
  error?: string | null;
  /** A save is being written: the Save button is disabled until it finishes. */
  busy?: boolean;
  onClose: () => void;
  /** Counts the text in the drawing, named under SVG for a cutter or plotter (svg-folie-uden-ark-01). */
  svgText?: () => SvgTextCount;
  onConfirm: (baseName: string, format: SaveAsFormat, renameActiveTab: boolean, copy2018?: boolean, svg?: SvgFileOptions) => void;
}

const SAVE_AS_FORMAT_OPTIONS: ReadonlyArray<{
  format: SaveAsFormat;
  ext: string;
  titleEn: string;
  titleDa: string;
  descEn: string;
  descDa: string;
}> = [
  {
    format: 'dwg',
    ext: '.dwg',
    titleEn: 'Binary DWG',
    titleDa: 'Binær DWG',
    descEn: 'R2000 (AC1015) binary CAD drawing',
    descDa: 'R2000 (AC1015) binær CAD-tegning',
  },
  {
    format: 'dxf',
    ext: '.dxf',
    titleEn: 'ASCII DXF',
    titleDa: 'ASCII DXF',
    descEn: 'AC1015 universal CAD exchange',
    descDa: 'AC1015 universel CAD-udveksling',
  },
  {
    format: 'f2d',
    ext: '.f2d',
    titleEn: 'Desk2D Project',
    titleDa: 'Desk2D-projekt',
    descEn: 'Full metadata, constraints & layers',
    descDa: 'Alle metadata, bindinger og lag',
  },
  {
    format: 'svg',
    ext: '.svg',
    titleEn: 'Vector SVG',
    titleDa: 'Vektor SVG',
    descEn: 'Scalable vector graphics for web/laser',
    descDa: 'Skalerbar vektorgrafik til web/laser',
  },
  {
    format: 'dwt',
    ext: '.dwt',
    titleEn: 'CAD Template',
    titleDa: 'CAD-skabelon',
    descEn: 'Layers, styles & blocks for DWG/DXF CAD — pen tables need Package → Template (.f2dt)',
    descDa: 'Lag, stilarter og blokke til DWG/DXF CAD — pennetabeller kræver Pakke → Skabelon (.f2dt)',
  },
];

export const SaveAsDialog: React.FC<SaveAsDialogProps> = ({
  open,
  dxfArrayNotice,
  desktop = false,
  initialName,
  initialFormat,
  currentTabFileName,
  beditBlockName,
  uiLang = 'en',
  error = null,
  busy = false,
  svgText,
  onClose,
  onConfirm,
}) => {
  const { tr } = useUiI18n();
  const da = uiLang === 'da';
  const [svgChoice, setSvgChoice] = useRememberedSvgChoice(open);
  const [name, setName] = useState(() => sanitizeDrawingBaseName(initialName, 'Drawing1'));
  const [format, setFormat] = useState<SaveAsFormat>(initialFormat);
  const [r2018, setR2018] = useState(false);
  const [renameTab, setRenameTab] = useState(true);
  const [syncedOpenKey, setSyncedOpenKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Counted only once SVG is chosen: it runs Text to Lines over every text object.
  const svgCount = useMemo(() => (open && format === 'svg' && svgText ? svgText() : { lines: 0, kept: 0 }), [open, format, svgText]);

  // Sync fields before paint and focus/select synchronously on open (never via a delayed timer that
  // can fire mid-typing and overwrite the user's filename or steal focus back from format buttons).
  const openKey = open ? `${initialName}\0${initialFormat}` : null;
  if (openKey !== syncedOpenKey) {
    setSyncedOpenKey(openKey);
    if (open) {
      setName(sanitizeDrawingBaseName(initialName, 'Drawing1'));
      setFormat(initialFormat);
      setR2018(false);
      setRenameTab(true);
    }
  }

  useIsomorphicLayoutEffect(() => {
    if (!openKey) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [openKey]);

  if (!open) return null;

  const offer2018 = desktop && format === 'dwg' && /Windows/.test(navigator.userAgent);
  const copy2018 = offer2018 && r2018;
  const arrayCopy = format === 'dxf' && dxfArrayNotice;
  const isNativeEditable = format === 'dwg' || format === 'dxf' || format === 'f2d';
  const safePreview = `${sanitizeDrawingBaseName(name, 'Drawing1')}.${format}`;

  // Nothing left to cut (svg-skaerefil-maal-01): no empty file; For viewing, another format and Cancel stay available.
  const svgBlocked = format === 'svg' && svgCutBlocked(svgChoice.purpose, svgCount);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || svgBlocked) return;
    onConfirm(sanitizeDrawingBaseName(name, 'Drawing1'), format, isNativeEditable && renameTab && !copy2018 && !arrayCopy, copy2018,
      format === 'svg' ? svgChoice : undefined);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-file-action"
        data-testid="save-as-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("Save Drawing As")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3>{tr("Save Drawing As… (SAVEAS)")}</h3>
          <button type="button" className="dock-close" onClick={onClose} aria-label={tr("Close dialog")}>
            ×
          </button>
        </div>
        <form onSubmit={submit}>
          <div className="modal-body">
            {beditBlockName && (
              <div className="file-action-notice">
                {trFmt("Block Editor ({v0}) is active — saving the pre-BEDIT drawing. Use BSAVE to commit block edits.", { v0: beditBlockName }, uiLang)}
              </div>
            )}

            <label className="form-field">
              <span>{tr("File Name")}</span>
              <input
                ref={inputRef}
                type="text"
                data-testid="save-as-filename-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={tr("Drawing1")}
              />
            </label>

            {(desktop || typeof (window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function') && (
              <div className="file-action-notice" data-testid="save-as-destination-hint">
                {tr("Choose the folder and confirm the filename in the next window.")}
              </div>
            )}

            <div className="file-format-grid" role="radiogroup" aria-label={tr("File format")}>
              {SAVE_AS_FORMAT_OPTIONS.map((opt) => (
                <button
                  key={opt.format}
                  type="button"
                  role="radio"
                  aria-checked={format === opt.format}
                  data-testid={`save-as-fmt-${opt.format}`}
                  className={`file-format-card ${format === opt.format ? 'active' : ''}`}
                  onClick={() => setFormat(opt.format)}
                >
                  <strong>{opt.ext.toUpperCase()}</strong>
                  <span>{da ? opt.titleDa : opt.titleEn}</span>
                  <small>{da ? opt.descDa : opt.descEn}</small>
                </button>
              ))}
            </div>

            {format === 'svg' && (
              <SvgPurposeChoice
                purpose={svgChoice.purpose}
                textToLines={svgChoice.textToLines}
                text={svgCount}
                uiLang={uiLang}
                onPurpose={(purpose) => setSvgChoice({ purpose })}
                onTextToLines={(textToLines) => setSvgChoice({ textToLines })}
              />
            )}
            {offer2018 && (
              <label className="check-row" style={{ marginTop: 10 }}>
                <input type="checkbox" checked={r2018} disabled={busy} onChange={e => setR2018(e.target.checked)} />
                <span>{tr("Save a DWG 2018 copy using a local CAD Core Console (accoreconsole.exe). This tab stays unchanged.")}</span>
              </label>
            )}
            {arrayCopy && <div className="file-action-notice" role="status">{arrayCopy}</div>}
            {initialFormat === 'f2d' && format === 'dxf' && !arrayCopy && (
              <div className="file-action-notice" role="status" data-testid="save-as-dxf-notice" style={{ marginTop: 10 }}>
                {buildSaveAsDxfDialogNotice({
                  currentTabFileName: currentTabFileName ?? `${sanitizeDrawingBaseName(initialName, 'Drawing1')}.f2d`,
                  targetFileName: safePreview,
                  renameTab,
                  lang: uiLang,
                })}
              </div>
            )}
            {isNativeEditable && !copy2018 && !arrayCopy && (
              <label className="check-row" style={{ marginTop: 10 }}>
                <input
                  type="checkbox"
                  checked={renameTab}
                  onChange={(e) => setRenameTab(e.target.checked)}
                />
                <span>
                  {format === 'f2d'
                    ? trFmt("Update this tab’s name and format to \"{v0}\"", { v0: safePreview }, uiLang)
                    // DWG and DXF can turn objects into loose geometry; then the tab stays the lossless original.
                    : trFmt("Update this tab’s name and format to \"{v0}\" if nothing is lost", { v0: safePreview }, uiLang)}
                </span>
              </label>
            )}

            {error && (
              <div className="file-action-notice" role="alert" data-testid="save-as-error" style={{ marginTop: 10 }}>
                {error}
              </div>
            )}
          </div>
          <div className="modal-footer">
            <span className="file-action-preview-pill" title={safePreview}>
              {safePreview}
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>
                {tr("Cancel")}
              </button>
              <button type="submit" className="btn-primary" data-testid="save-as-confirm-btn" disabled={busy || svgBlocked} aria-busy={busy}>
                {busy ? (tr("Saving …")) : trFmt("Save {v0}", { v0: safePreview }, uiLang)}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

/* ---------- BATCH EXPORT DIALOG (EXPORT ALL AS PDF / DWG / DXF / F2D / SVG) ---------- */

export interface BatchExportDialogProps {
  open: boolean;
  initialFormat: BatchExportFormat;
  tabs: ReadonlyArray<FileTabSummary & { source: BatchSource }>;
  uiLang?: AppLanguage;
  onClose: () => void;
  /** Nothing in the selected drawings prints: go to that drawing and open Layers, where Plot is turned on. */
  onOpenLayers?: (tabId: string) => void;
  onExport: (
    sources: BatchSource[],
    format: BatchExportFormat,
    pdfConfig: BatchPdfConfig,
    archiveBaseName: string,
  ) => boolean | Promise<boolean>;
}

// Tab labels in every UI language (nest-eksport-rest User Test R1 B7): the PDF labels are translated, the format
// names stay as they are.
const BATCH_FORMAT_TABS: ReadonlyArray<{ id: BatchExportFormat; label: string; translate?: true }> = [
  { id: 'pdf-merged', label: 'PDF (Merged)', translate: true },
  { id: 'pdf-zip', label: 'PDF (Separate ZIP)', translate: true },
  { id: 'dwg-zip', label: 'DWG (.zip)' },
  { id: 'dxf-zip', label: 'DXF (.zip)' },
  { id: 'f2d-zip', label: 'F2D (.zip)' },
  { id: 'svg-zip', label: 'SVG (.zip)' },
];

const PAPER_KEYS = Object.keys(PAPER_SIZES_MM) as PaperSizeName[];

export const BatchExportDialog: React.FC<BatchExportDialogProps> = ({
  open,
  initialFormat,
  tabs,
  uiLang = 'en',
  onClose,
  onOpenLayers,
  onExport,
}) => {
  const { tr } = useUiI18n();
  const da = uiLang === 'da';
  const [format, setFormat] = useState<BatchExportFormat>(initialFormat);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(tabs.map((t) => t.tabId)));
  const [archiveBaseName, setArchiveBaseName] = useState(() =>
    defaultBatchExportFileName(initialFormat, tabs.map((t) => t.docName)),
  );
  const [userEditedName, setUserEditedName] = useState(false);

  // PDF options
  const [useDocLayoutSettings, setUseDocLayoutSettings] = useState(BATCH_PDF_DEFAULTS.useDocLayoutSettings);
  const [paperSize, setPaperSize] = useState<PaperSizeName>(BATCH_PDF_DEFAULTS.paperSize);
  const [orientation, setOrientation] = useState<'landscape' | 'portrait'>(BATCH_PDF_DEFAULTS.orientation);
  const [monochrome, setMonochrome] = useState(BATCH_PDF_DEFAULTS.monochrome);
  const [includeSheetBorder, setIncludeSheetBorder] = useState(BATCH_PDF_DEFAULTS.includeSheetBorder);
  const [includeTitleBlock, setIncludeTitleBlock] = useState(BATCH_PDF_DEFAULTS.includeTitleBlock);
  const [includeLayers, setIncludeLayers] = useState(BATCH_PDF_DEFAULTS.includeLayers);
  const [pdfA, setPdfA] = useState(BATCH_PDF_DEFAULTS.pdfA);
  const [includeAllLayouts, setIncludeAllLayouts] = useState(BATCH_PDF_DEFAULTS.includeAllLayouts);
  const [failed, setFailed] = useState(false);
  const wasOpen = useRef(false);
  const cardRef = useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!opening) return;
    setFailed(false);
    setFormat(initialFormat);
    setSelectedIds(new Set(tabs.map((t) => t.tabId)));
    setArchiveBaseName(defaultBatchExportFileName(initialFormat, tabs.map((t) => t.docName)));
    setUserEditedName(false);
    // The keyboard starts on the chosen format, inside this dialog (the shared dialog host draws nothing for it).
    cardRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"], [role="tab"]')?.focus();
  }, [open, initialFormat, tabs]);

  const isPdf = format === 'pdf-merged' || format === 'pdf-zip';
  const selectedTabs = useMemo(() => tabs.filter(t => selectedIds.has(t.tabId)), [tabs, selectedIds]);
  React.useEffect(() => {
    if (!open || userEditedName) return;
    setArchiveBaseName(defaultBatchExportFileName(format, selectedTabs.map((t) => t.docName)));
  }, [open, userEditedName, format, selectedTabs]);
  const missing = selectedTabs.length !== selectedIds.size;
  // Every selected sheet would be an empty page: say why before the click instead of writing an empty PDF.
  const pdfPrintsNothing = useMemo(
    () => isPdf && batchPdfPrintsNothing(selectedTabs.map((t) => t.source), includeAllLayouts),
    [isPdf, selectedTabs, includeAllLayouts],
  );
  // What the PDF gets, worked out the way the export does it: the page count, the sheets left out and the colour.
  const pdfPlan = useMemo(() => isPdf ? planBatchPdf(selectedTabs.map((t) => t.source), {
    paperSize, orientation, monochrome, includeTitleBlock, includeSheetBorder, includeLayers, pdfA, useDocLayoutSettings, includeAllLayouts,
  }) : null, [isPdf, selectedTabs, paperSize, orientation, monochrome, includeTitleBlock, includeSheetBorder, includeLayers, pdfA, useDocLayoutSettings, includeAllLayouts]);
  const pdfSources = useMemo(() => isPdf ? selectedTabs.map(t => ({
    tabId: t.tabId, doc: t.source.doc, fileName: `${t.index + 1}. ${t.displayFileName}`, sheetNumber: '',
  })) : null, [isPdf, selectedTabs]);
  if (!open) return null;

  // Match the ZIP writer's selection order even when only one duplicate is checked.
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const tab of tabs) {
    const name = tab.displayFileName.toLowerCase();
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  const destinations = new Map<string, string>();
  if (!isPdf && duplicates.size) {
    const ext = format.replace('-zip', '');
    const names = deduplicateBatchFileNames(selectedTabs.map(t => ({ baseName: t.docName, ext })));
    selectedTabs.forEach((t, i) => destinations.set(t.tabId, names[i]));
  }
  const totalSheets = pdfPlan?.pages.length ?? 0;
  const outExt = format === 'pdf-merged' ? 'pdf' : 'zip';
  const fallbackBaseName = defaultBatchExportFileName(format, selectedTabs.map((t) => t.docName));
  const outFileName = `${sanitizeDrawingBaseName(archiveBaseName, fallbackBaseName)}.${outExt}`;

  const handleSelectFormat = (next: BatchExportFormat) => {
    setFormat(next);
    if (!userEditedName) {
      setArchiveBaseName(defaultBatchExportFileName(next, selectedTabs.map((t) => t.docName)));
    }
  };

  const toggleTab = (tabId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(tabId)) next.delete(tabId);
      else next.add(tabId);
      return next;
    });
  };

  const handleExport = async () => {
    if (missing || selectedTabs.length === 0) return;
    const exported = await onExport(
      selectedTabs.map(t => t.source),
      format,
      {
        paperSize,
        orientation,
        monochrome,
        includeTitleBlock,
        includeSheetBorder,
        includeLayers,
        pdfA,
        useDocLayoutSettings,
        includeAllLayouts,
        archiveBaseName: sanitizeDrawingBaseName(archiveBaseName, fallbackBaseName),
      },
      sanitizeDrawingBaseName(archiveBaseName, fallbackBaseName),
    );
    setFailed(!exported);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={cardRef}
        className="modal-card modal-batch-export"
        data-testid="batch-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("Batch Export All Drawings")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3>
            {isPdf
              ? tr("Export All as PDF (EXPORTALLPDF)")
              : tr("Batch Export All Drawings (BATCHEXPORT)")}
          </h3>
          <button type="button" className="dock-close" onClick={onClose} aria-label={tr("Close dialog")}>
            ×
          </button>
        </div>

        <form onSubmit={e => e.preventDefault()}>
          <div className="modal-body">
            <div className="batch-format-tabs" role="tablist">
              {BATCH_FORMAT_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={format === t.id}
                  data-testid={`batch-format-${t.id}`}
                  className={`batch-format-tab ${format === t.id ? 'active' : ''}`}
                  onClick={() => handleSelectFormat(t.id)}
                >
                  {t.translate ? tr(t.label) : t.label}
                </button>
              ))}
            </div>

            <div className="batch-tab-list-header">
              <span>
                {trFmt("Drawings ({v0} of {v1} selected)", { v0: selectedTabs.length, v1: tabs.length }, uiLang)}
              </span>
              <div className="batch-select-actions">
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => setSelectedIds(new Set(tabs.map((t) => t.tabId)))}
                >
                  {tr("All")}
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => setSelectedIds(new Set(tabs.filter((t) => t.dirty).map((t) => t.tabId)))}
                  disabled={!tabs.some((t) => t.dirty)}
                >
                  {tr("Modified")}
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => setSelectedIds(new Set())}
                >
                  {tr("None")}
                </button>
              </div>
            </div>

            <div className="batch-tab-checklist" data-testid="batch-tab-checklist">
              {tabs.map((t) => {
                const checked = selectedIds.has(t.tabId);
                const duplicate = duplicates.has(t.displayFileName.toLowerCase());
                return (
                  <label key={t.tabId} className={`batch-tab-row ${checked ? 'checked' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTab(t.tabId)}
                    />
                    <span className="batch-tab-name">
                      {t.index + 1}. {t.displayFileName}
                      {t.dirty ? ' *' : ''}
                      {duplicate && checked && destinations.has(t.tabId) && (
                        <span className="batch-destination"> &rarr; {destinations.get(t.tabId)}</span>
                      )}
                      {t.beditBlockName ? ` [BEDIT: ${t.beditBlockName}]` : ''}
                    </span>
                    <span className="batch-tab-meta">
                      {t.entityCount} {tr("ent.")}
                      {(() => {
                        // The sheets this drawing puts in the PDF (untouched default sheets are left out).
                        const n = isPdf ? batchPdfSheetCount(t.source.doc, includeAllLayouts) : 0;
                        return n > 1 ? ` · ${n} ${tr("sheets")}` : '';
                      })()}
                    </span>
                  </label>
                );
              })}
            </div>

            {pdfPrintsNothing && (
              <div role="alert" className="file-action-notice warning nothing-to-print" data-testid="batch-export-nothing-to-print">
                <div>{nothingToPrintInDrawingsText(uiLang)}</div>
                {onOpenLayers && selectedTabs[0] && (
                  <button type="button" className="mini-btn accent" data-testid="batch-export-open-layers"
                    onClick={() => { onClose(); onOpenLayers(selectedTabs[0].tabId); }}>
                    {openLayersLabel(uiLang)}
                  </button>
                )}
              </div>
            )}
            {pdfPlan && !pdfPrintsNothing && (pdfPlan.untouchedLeftOut > 0 || pdfPlan.emptyLeftOut.length > 0 || pdfPlan.mixedMonochromePages > 0) && (
              <div role="status" className="file-action-notice" data-testid="batch-pdf-plan">
                {pdfPlan.untouchedLeftOut > 0 && (
                  <div data-testid="batch-pdf-untouched">{untouchedSheetsLeftOutText(pdfPlan.untouchedLeftOut, uiLang)}</div>
                )}
                {pdfPlan.emptyLeftOut.length > 0 && (
                  <div data-testid="batch-pdf-empty">{sheetsPrintNothingText(pdfPlan.emptyLeftOut, uiLang)}</div>
                )}
                {pdfPlan.mixedMonochromePages > 0 && (
                  <div data-testid="batch-pdf-mixed-colour">{mixedMonochromeText(pdfPlan.mixedMonochromePages, totalSheets, 'batch', uiLang)}</div>
                )}
              </div>
            )}
            {(missing || failed) && (
              <div role="alert" className="file-action-notice warning">
                {missing
                  ? tr('A selected drawing closed. Select your drawings again.')
                  : tr('Export stopped. Check the selected drawings and try again.')}
                <button type="button" className="mini-btn" onClick={() => {
                  setSelectedIds(new Set(selectedTabs.map(t => t.tabId)));
                  setFailed(false);
                }}>{tr('Use current selection')}</button>
              </div>
            )}
            {selectedTabs.length === 0 && (
              <div className="file-action-notice warning">
                <span>
                  {tr("No drawings selected. Choose at least one tab to export.")}
                </span>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => setSelectedIds(new Set(tabs.map((t) => t.tabId)))}
                >
                  {tr("Select All Tabs")}
                </button>
              </div>
            )}

            {isPdf && (
              <div className="batch-pdf-options">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={useDocLayoutSettings}
                    onChange={(e) => setUseDocLayoutSettings(e.target.checked)}
                  />
                  <span>
                    {tr("Also use each sheet's own colour and title block")}
                  </span>
                </label>

                {!useDocLayoutSettings && (
                  <div className="form-grid-2" style={{ marginTop: 8 }}>
                    <label className="form-field">
                      <span>{tr("Paper Size")}</span>
                      <select
                        value={paperSize}
                        onChange={(e) => setPaperSize(e.target.value as PaperSizeName)}
                      >
                        {PAPER_KEYS.map((k) => (
                          <option key={k} value={k}>
                            {k} ({PAPER_SIZES_MM[k].width}×{PAPER_SIZES_MM[k].height} {tr("mm)")}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field">
                      <span>{tr("Orientation")}</span>
                      <select
                        value={orientation}
                        onChange={(e) => setOrientation(e.target.value as 'landscape' | 'portrait')}
                      >
                        <option value="landscape">{tr("Landscape")}</option>
                        <option value="portrait">{tr("Portrait")}</option>
                      </select>
                    </label>
                    <span className="prop-hint" style={{ gridColumn: '1 / -1' }} data-testid="batch-own-paper-hint">
                      {tr('Sheets you have set up always keep their own paper size and orientation. This paper is only for drawings without their own sheets.')}
                    </span>
                  </div>
                )}

                <div className="batch-pdf-checks">
                  {!useDocLayoutSettings && (
                    <>
                      <label className="check-row">
                        <input type="checkbox" checked={monochrome} onChange={(e) => setMonochrome(e.target.checked)} />
                        <span>{tr("Monochrome (B&W)")}</span>
                      </label>
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={includeTitleBlock}
                          onChange={(e) => setIncludeTitleBlock(e.target.checked)}
                        />
                        <span>{tr("Include Title Block")}</span>
                      </label>
                      <label className="check-row">
                        <input type="checkbox" checked={includeSheetBorder} onChange={(e) => setIncludeSheetBorder(e.target.checked)} />
                        <span>{tr("Print sheet border")}</span>
                      </label>
                    </>
                  )}
                  <label className="check-row">
                    <input type="checkbox" checked={includeLayers} onChange={(e) => setIncludeLayers(e.target.checked)} />
                    <span>{tr("Toggleable CAD Layers (OCG)")}</span>
                  </label>
                  <label className="check-row">
                    <input type="checkbox" checked={pdfA} onChange={(e) => setPdfA(e.target.checked)} />
                    <span>{tr("sRGB colour profile + document info (not certified PDF/A)")}</span>
                  </label>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={includeAllLayouts}
                      onChange={(e) => setIncludeAllLayouts(e.target.checked)}
                    />
                    <span>{tr("Include all layouts per drawing")}</span>
                  </label>
                </div>
              </div>
            )}

            <label className="form-field" style={{ marginTop: 10 }}>
              <span>{tr("Output File Name")}</span>
              <input
                type="text"
                data-testid="batch-export-filename"
                value={archiveBaseName}
                onChange={(e) => {
                  setArchiveBaseName(e.target.value);
                  setUserEditedName(true);
                }}
              />
            </label>
          </div>

          <div className="modal-footer">
            <span className="file-action-preview-pill" title={outFileName}>
              {isPdf
                ? trFmt(totalSheets === 1 ? '1 page → {file}' : '{count} pages → {file}', { count: totalSheets, file: outFileName }, uiLang)
                : trFmt(selectedTabs.length === 1 ? '1 file → {file}' : '{count} files → {file}', { count: selectedTabs.length, file: outFileName }, uiLang)}
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>
                {tr("Cancel")}
              </button>
              <PdfExportButton
                type="submit"
                source={pdfSources}
                lang={uiLang}
                onExport={() => void handleExport()}
                data-testid="batch-export-confirm-btn"
                disabled={missing || selectedTabs.length === 0 || pdfPrintsNothing}
              >
                {format === 'pdf-merged'
                  ? tr("Export Merged PDF")
                  : format === 'pdf-zip'
                    ? tr("Export PDF ZIP")
                    : tr("Export ZIP")}
              </PdfExportButton>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

/* ---------- CLOSE ALL / CLOSE OTHERS UNSAVED CONFIRMATION DIALOG ---------- */

export interface CloseAllConfirmDialogProps {
  open: boolean;
  mode: 'all' | 'others';
  unsavedTabs: ReadonlyArray<FileTabSummary>;
  totalToClose: number;
  uiLang?: AppLanguage;
  onCancel: () => void;
  onSaveAndClose: () => void;
  onDiscardAndClose: () => void;
}

export const CloseAllConfirmDialog: React.FC<CloseAllConfirmDialogProps> = ({
  open,
  mode,
  unsavedTabs,
  totalToClose,
  uiLang = 'en',
  onCancel,
  onSaveAndClose,
  onDiscardAndClose,
}) => {
  const { tr } = useUiI18n();
  const da = uiLang === 'da';
  if (!open) return null;

  const title =
    mode === 'all'
      ? trFmt("Close All Tabs ({v0})?", { v0: totalToClose }, uiLang)
      : trFmt("Close Other Tabs ({v0})?", { v0: totalToClose }, uiLang);

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div
        className="modal-card modal-file-action"
        data-testid="close-all-confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3>{title}</h3>
          <button type="button" className="dock-close" onClick={onCancel} aria-label={tr("Close dialog")}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <p className="file-action-summary">
            {da
              ? `${unsavedTabs.length} ${unsavedTabs.length === 1 ? 'tegning har' : 'tegninger har'} ugemte ændringer:`
              : `${unsavedTabs.length} ${unsavedTabs.length === 1 ? 'drawing has' : 'drawings have'} unsaved changes:`}
          </p>
          <ul className="unsaved-tab-list">
            {unsavedTabs.map((t) => (
              <li key={t.tabId}>
                <strong>{t.displayFileName}</strong>
                {t.beditBlockName && (
                  <span className="unsaved-bedit-badge">
                    {trFmt("BEDIT: {v0}", { v0: t.beditBlockName }, uiLang)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <button type="button" className="btn-secondary" onClick={onCancel}>
            {tr("Cancel")}
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn-danger"
              data-testid="close-all-discard-btn"
              onClick={onDiscardAndClose}
            >
              {tr("Discard & Close")}
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="close-all-save-btn"
              onClick={onSaveAndClose}
            >
              {tr("Save All & Close")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ---------- DESKTOP WINDOW CLOSE UNSAVED CONFIRMATION DIALOG ---------- */

export interface WindowCloseConfirmDialogProps {
  open: boolean;
  unsavedTabs: ReadonlyArray<FileTabSummary & { readonly beditDirty?: boolean }>;
  hasDirtyBedit?: boolean;
  scriptRunning?: boolean;
  focusNonce?: number;
  uiLang?: AppLanguage;
  onStay: () => void;
  onSaveAndClose: () => void;
  onDiscardAndClose: () => void;
}

export const WindowCloseConfirmDialog: React.FC<WindowCloseConfirmDialogProps> = ({
  open,
  unsavedTabs,
  hasDirtyBedit = false,
  scriptRunning = false,
  focusNonce = 0,
  uiLang = 'en',
  onStay,
  onSaveAndClose,
  onDiscardAndClose,
}) => {
  const { tr } = useUiI18n();
  const dialogRef = useRef<HTMLDivElement>(null);
  const stayBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => {
      stayBtnRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, [open, focusNonce]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onStay();
        return;
      }
      if (e.key === 'Tab') {
        const root = dialogRef.current;
        if (!root) return;
        const focusables = Array.from(
          root.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true');
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const active = document.activeElement as HTMLElement | null;
        const idx = active ? focusables.indexOf(active) : -1;
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          const prev = idx <= 0 ? focusables[focusables.length - 1] : focusables[idx - 1];
          prev.focus();
        } else {
          const next = idx < 0 || idx >= focusables.length - 1 ? focusables[0] : focusables[idx + 1];
          next.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onStay]);

  if (!open) return null;

  const count = unsavedTabs.length;
  const title =
    count > 1
      ? trFmt("Save changes in {v0} drawings before closing?", { v0: count }, uiLang)
      : count === 1
        ? tr("Save changes before closing?")
        : tr("Close Desk2D while a script is running?");

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onStay();
      }}
    >
      <div
        ref={dialogRef}
        className="modal-card modal-file-action"
        data-testid="window-close-confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="window-close-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 id="window-close-dialog-title">{title}</h3>
          <button type="button" className="dock-close" onClick={onStay} aria-label={tr("Close dialog")}>
            ×
          </button>
        </div>
        <div className="modal-body">
          {count > 0 && (
            <>
              <p className="file-action-summary">
                {count === 1
                  ? tr("This drawing has unsaved changes:")
                  : trFmt("{v0} drawings have unsaved changes:", { v0: count }, uiLang)}
              </p>
              <ul className="unsaved-tab-list" data-testid="window-close-unsaved-list">
                {unsavedTabs.map((t) => (
                  <li key={t.tabId}>
                    <strong>{t.displayFileName}</strong>
                    {t.beditBlockName && (
                      <span className="unsaved-bedit-badge">
                        {trFmt("BEDIT: {v0}", { v0: t.beditBlockName }, uiLang)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {hasDirtyBedit && (
            <div
              className="file-action-notice"
              role="status"
              data-testid="window-close-bedit-notice"
              style={count > 0 ? { marginTop: 10 } : undefined}
            >
              {tr("Block Editor has unsaved edits. Save or close the block (BSAVE / BCLOSE) before saving and closing.")}
            </div>
          )}
          {scriptRunning && (
            <div
              className="file-action-notice"
              role="status"
              data-testid="window-close-script-notice"
              style={count > 0 || hasDirtyBedit ? { marginTop: 10 } : undefined}
            >
              {tr("A script is currently running. Closing now will stop it before its result is added.")}
            </div>
          )}
        </div>
        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <button
            ref={stayBtnRef}
            type="button"
            className="btn-secondary"
            data-testid="window-close-stay-btn"
            onClick={onStay}
          >
            {tr("Stay")}
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn-danger"
              data-testid="window-close-discard-btn"
              onClick={onDiscardAndClose}
            >
              {tr("Close without saving")}
            </button>
            {count > 0 && (
              <button
                type="button"
                className="btn-primary"
                data-testid="window-close-save-btn"
                onClick={onSaveAndClose}
              >
                {count > 1 ? tr("Save All") : tr("Save")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ---------- RENAME DRAWING DIALOG ---------- */

export interface RenameDrawingDialogProps {
  open: boolean;
  initialName: string;
  format: DefaultDrawingFormat;
  uiLang?: AppLanguage;
  onClose: () => void;
  onConfirm: (nextBaseName: string) => void;
}

export const RenameDrawingDialog: React.FC<RenameDrawingDialogProps> = ({
  open,
  initialName,
  format,
  uiLang = 'en',
  onClose,
  onConfirm,
}) => {
  const { tr } = useUiI18n();
  const da = uiLang === 'da';
  const [name, setName] = useState(() => sanitizeDrawingBaseName(initialName, 'Drawing1'));
  const [syncedOpenKey, setSyncedOpenKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const openKey = open ? initialName : null;
  if (openKey !== syncedOpenKey) {
    setSyncedOpenKey(openKey);
    if (open) setName(sanitizeDrawingBaseName(initialName, 'Drawing1'));
  }

  useIsomorphicLayoutEffect(() => {
    if (!openKey) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [openKey]);

  if (!open) return null;

  const preview = `${sanitizeDrawingBaseName(name, 'Drawing1')}.${format}`;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    onConfirm(sanitizeDrawingBaseName(name, 'Drawing1'));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-file-action"
        data-testid="rename-drawing-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("Rename Drawing")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3>{tr("Rename Drawing (RENAMEDWG)")}</h3>
          <button type="button" className="dock-close" onClick={onClose} aria-label={tr("Close dialog")}>
            ×
          </button>
        </div>
        <form onSubmit={submit}>
          <div className="modal-body">
            <label className="form-field">
              <span>{tr("New Drawing Name")}</span>
              <input
                ref={inputRef}
                type="text"
                data-testid="rename-drawing-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={tr("Drawing1")}
              />
            </label>
          </div>
          <div className="modal-footer">
            <span className="file-action-preview-pill">{preview}</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>
                {tr("Cancel")}
              </button>
              <button type="submit" className="btn-primary" data-testid="rename-drawing-confirm-btn">
                {tr("Rename")}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
