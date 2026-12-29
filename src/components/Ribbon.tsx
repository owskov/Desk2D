import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppLanguage,
  AppUpdateState,
  BLANK_DRAWING_TEMPLATES,
  CadDocument,
  CadUnit,
  canDirectRestartAppUpdate,
  DefaultDrawingFormat,
  DrawingSettings,
  DrawingTemplateId,
  FeatureGroupId,
  filterVisibleRibbonTabs,
  formatRibbonButtonTitle,
  formatPowerEditTooltip,
  getActiveAnnotationScale,
  getRibbonTabLabel,
  getLayer,
  getRibbonTabSummary,
  getVisibleRibbonTabs,
  hasActionableAppUpdate,
  isDrawingTemplateId,
  isFeatureEnabled,
  type LinetypeChoiceState,
  type LinetypeName,
  RibbonTabId,
  SAMPLE_DRAWING_TEMPLATES,
  setRibbonTabVisibility,
  trBi,
  trUi,
  tUi,
} from '@core/index';
import { CadIcon } from './CadIcons';
import { formatDrawingScale } from '@core/drawingScale';
import { constraintKindHelp, constraintKindName } from '@parametric/parametricText';
import { PowerEditRibbonGroups } from './PowerEditRibbonGroups';
import { ActiveDialog } from './Dialogs';
import {
  notifyRibbonToolActivated,
  useCommandLearningEnabled,
  useRibbonButtonHighlight,
  useRibbonTabHighlight,
} from './commandLearningStore';
import { FileMenuDropdown } from './FileActionsDialogs';
import { useUiI18n } from './UiLanguageContext';
import { requestSymbolLibraryCategory } from './SymbolLibraryPanel';
import { getRibbonReveal, isRibbonInventoryMode, isRibbonInventoryNarrow, useRibbonReveal } from './ribbonReveal';
import { LinetypePicker } from './LinetypePicker';

export type RibbonTab = RibbonTabId;

interface RibbonToolCtxValue {
  activeCommand: string | null;
  uiLang: AppLanguage;
  customAliases?: Record<string, string>;
  lispCommands?: Record<string, string>;
  onRunCommand: (cmd: string) => void;
  /** A tool button with its own action (a dialog, an export) was clicked; `cmd` is the command it stands for. */
  onToolButton?: (cmd: string) => void;
}

const RibbonToolContext = createContext<RibbonToolCtxValue>({
  activeCommand: null,
  uiLang: 'en',
  onRunCommand: () => undefined,
});

// Keep the translated label intact for assistive technology even when the
// compact toolbar omits a redundant symbol next to the word.
function TopbarLabel({ children }: { children: string }) {
  const prefix = children.match(/^[+☀☾⚙?⚑]\s+/u)?.[0];
  return (
    <span className="topbar-label">
      {prefix && <span className="topbar-symbol">{prefix}</span>}
      {children.slice(prefix?.length ?? 0)}
    </span>
  );
}

const RibbonTabButton: React.FC<{
  tab: RibbonTab;
  label: string;
  activeTab: RibbonTab;
  visibleTabs: readonly RibbonTab[];
  showPreview: boolean;
  aiEnabled: boolean;
  onSelect: (tab: RibbonTab) => void;
}> = React.memo(({ tab, label, activeTab, visibleTabs, showPreview, aiEnabled, onSelect }) => {
  const highlighted = useRibbonTabHighlight(tab, activeTab, visibleTabs, showPreview, aiEnabled);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={activeTab === tab}
      tabIndex={activeTab === tab ? 0 : -1}
      data-ribbon-tab={tab}
      data-cli-tab-highlight={highlighted ? 'true' : undefined}
      className={`ribbon-tab-btn ${activeTab === tab ? 'active' : ''} ${highlighted ? 'cli-tab-match' : ''}`}
      onClick={() => onSelect(tab)}
    >
      <TopbarLabel>{label}</TopbarLabel>
    </button>
  );
});

const RibbonHintButton: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    hintCmd: string;
    hintLabel?: string;
    keepWhileActive?: boolean;
    suppressHintOnClick?: boolean;
    'data-testid'?: string;
  }
> = React.memo(
  ({
    hintCmd,
    hintLabel,
    keepWhileActive,
    suppressHintOnClick,
    className = '',
    title,
    onClick,
    children,
    ...rest
  }) => {
    const { uiLang, customAliases, lispCommands } = useContext(RibbonToolContext);
    const learningEnabled = useCommandLearningEnabled();
    const highlight = useRibbonButtonHighlight(hintCmd);
    const highlightClass =
      highlight === 'spotlight'
        ? 'cli-hint-spotlight'
        : highlight === 'preview'
          ? 'cli-hint-match'
          : '';
    const translatedHintLabel = hintLabel ? trUi(hintLabel, uiLang) : undefined;
    const computedTitle = translatedHintLabel
      ? formatRibbonButtonTitle(translatedHintLabel, hintCmd, uiLang, customAliases, undefined, learningEnabled, lispCommands)
      : (title ? trUi(title, uiLang) : title);
    return (
      <button
        type="button"
        {...rest}
        title={computedTitle}
        data-ribbon-cmd={hintCmd}
        data-cli-highlight={highlight ?? undefined}
        className={`${className}${highlightClass ? ` ${highlightClass}` : ''}`}
        onClick={(e) => {
          if (!suppressHintOnClick) {
            notifyRibbonToolActivated(hintCmd, { keepWhileActive });
          }
          onClick?.(e);
          // Mouse clicks on Ribbon/QAT buttons must not trap keyboard focus on the button
          // (otherwise subsequent typed CAD commands are swallowed and Enter re-clicks the button).
          if (e.detail > 0) e.currentTarget.blur();
        }}
      >
        {children}
      </button>
    );
  },
);

/** Plain-language labels for the isometric grid & split-view toggles (RAPPORT §4: "VP:single" / "Iso Grid"). */
function isoGridLabel(on: boolean | undefined, plane: string | undefined, lang: AppLanguage | undefined): string {
  if (!on) return trUi('Iso Grid', lang);
  const p = plane ?? 'top';
  const names: Record<string, string> = { top: 'Top', right: 'Right', left: 'Left' };
  return `Iso: ${trUi(names[p] ?? names.top, lang)}`;
}

function splitViewLabel(mode: string | undefined, lang: AppLanguage | undefined): string {
  switch (mode) {
    case '2v': return trUi('Split: 2 ◫', lang);
    case '2h': return trUi('Split: 2 ⊟', lang);
    case '4': return trUi('Split: 4 ⊞', lang);
    default: return trUi('Split: 1 ▢', lang);
  }
}

const ToolBtn: React.FC<{
  /** A verified compound boundary for a translated ribbon label. */
  annotateWord?: string;
  homeWord?: string;
  cmd: string;
  label: string;
  ariaLabel?: string;
  icon?: string | false;
  large?: boolean;
  onClick?: () => void;
  title?: string;
  /** Plain-language "when to use" text; the tooltip then follows the learning-hint setting and custom aliases. */
  describe?: string;
  hintCmd?: string | null;
  suppressHintOnClick?: boolean;
  /** Plain-language explanation shown in the tooltip before the command hint. */
  desc?: string;
  /** Shows the button as active while the panel it opens is open. */
  open?: boolean;
}> = React.memo(({ cmd, label, ariaLabel, icon, large, onClick, title, describe, hintCmd, suppressHintOnClick, desc, annotateWord, homeWord, open }) => {
  const { activeCommand, uiLang, customAliases, lispCommands, onRunCommand, onToolButton } = useContext(RibbonToolContext);
  const learningEnabled = useCommandLearningEnabled();
  const effectiveHintCmd = hintCmd === undefined ? cmd : hintCmd;
  const highlight = useRibbonButtonHighlight(effectiveHintCmd);
  const active = open || activeCommand === cmd;
  const highlightClass =
    highlight === 'spotlight'
      ? 'cli-hint-spotlight'
      : highlight === 'preview'
        ? 'cli-hint-match'
        : '';
  const localizedLabel = trUi(label, uiLang, cmd === 'POINT' ? 'cmdLabel' : undefined);
  // Only mark the exact translation. A revised or custom label stays intact.
  const word = homeWord ?? ((uiLang === 'de' || uiLang === 'da') ? annotateWord : undefined);
  const parts = word?.replace('-', '') === localizedLabel ? word.split('-') : null;
  const localizedDesc = desc ? trUi(desc, uiLang) : undefined;
  const localizedTitle = title ? trUi(title, uiLang) : undefined;
  const computedTitle = describe
    ? formatPowerEditTooltip({ label, cmd, when: describe }, learningEnabled, customAliases, uiLang)
    : formatRibbonButtonTitle(
        localizedDesc ? `${localizedLabel}: ${localizedDesc}` : localizedLabel,
        effectiveHintCmd,
        uiLang,
        customAliases,
        localizedTitle,
        learningEnabled,
        lispCommands,
      );
  return (
    <button
      type="button"
      aria-label={ariaLabel ?? (parts ? localizedLabel : undefined)}
      data-ribbon-cmd={effectiveHintCmd ?? undefined}
      data-cli-highlight={highlight ?? undefined}
      className={`cad-tool-btn ${large ? 'large' : 'compact'} ${active ? 'active' : ''}${highlightClass ? ` ${highlightClass}` : ''}`}
      onClick={(e) => {
        if (!suppressHintOnClick) {
          notifyRibbonToolActivated(effectiveHintCmd, {
            keepWhileActive: !onClick,
          });
        }
        if (onClick) {
          onToolButton?.(cmd); // Academy Mode shows the same film as for the typed command
          onClick();
        } else onRunCommand(cmd);
        // Pointer clicks on Ribbon tools return focus to the workspace so typing/Enter reach the CLI.
        if (e.detail > 0) e.currentTarget.blur();
      }}
      title={computedTitle}
    >
      {icon !== false && <CadIcon name={icon ?? cmd} size={large ? 20 : 15} />}
      {parts ? (
        <span data-annotate-word={annotateWord ? cmd : undefined} data-home-word={homeWord ? cmd : undefined}>{parts[0]}<span aria-hidden="true" />{parts[1]}</span>
      ) : <span>{localizedLabel}</span>}
    </button>
  );
});

/**
 * The More curves button opens a labelled tool list below the Draw panel.
 * Fixed positioning escapes the strip's overflow clipping; closes on pick, outside click or Escape.
 */
/** True below 1400 px wide: the full Annotate tab no longer fits, so Wiring collapses to a slide-out. */
function useNarrowRibbon(): boolean {
  const query = '(max-width: 1399px)';
  const [narrow, setNarrow] = useState(() => isRibbonInventoryNarrow() ?? (typeof window !== 'undefined' && !!window.matchMedia?.(query).matches));
  const restoreFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => {
      // The focused Rooms button is replaced when the ribbon crosses the breakpoint.
      restoreFocus.current = document.activeElement?.closest<HTMLElement>('.ribbon-rooms') ?? null;
      setNarrow(mq.matches);
    };
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  React.useLayoutEffect(() => {
    restoreFocus.current?.querySelector('button')?.focus();
    restoreFocus.current = null;
  }, [narrow]);
  return narrow;
}

const RibbonSlideOut: React.FC<{
  title: string;
  testId: string;
  hint: string;
  children: React.ReactNode;
  /** Render the trigger as a large tool button (icon + label) instead of a group title. */
  icon?: string;
}> = ({ title, testId, hint, children, icon }) => {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  // F1 Help »Show on the Ribbon« opens the slide-out that holds the button.
  const reveal = useRibbonReveal();
  useEffect(() => {
    if (reveal?.slideout === testId && btnRef.current) setAnchor(btnRef.current.getBoundingClientRect());
  }, [reveal?.seq, reveal?.slideout, testId]);
  useEffect(() => {
    if (!anchor) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setAnchor(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.modal-backdrop:not(.modal-docked-host), [aria-modal="true"]')) return;
      e.preventDefault();
      if (popRef.current?.closest('.ribbon-rooms') && popRef.current.contains(document.activeElement)) {
        btnRef.current?.focus();
      }
      setAnchor(null);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [anchor]);
  if (isRibbonInventoryMode()) {
    return (
      <div data-inventory-slideout={testId} data-inventory-title={title}>
        {children}
      </div>
    );
  }
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={icon ? 'cad-tool-btn large ribbon-slideout-trigger' : 'ribbon-group-title ribbon-group-expander'}
        data-testid={testId}
        aria-expanded={anchor ? 'true' : 'false'}
        aria-haspopup="true"
        title={hint}
        onClick={() => setAnchor(anchor ? null : (btnRef.current?.getBoundingClientRect() ?? null))}
      >
        {icon && <CadIcon name={icon} size={20} />}
        {icon ? <span>{title} ▾</span> : <>{title} ▾</>}
      </button>
      {anchor && (
        <div
          ref={popRef}
          className="ribbon-slideout"
          role="group"
          aria-label={hint}
          data-testid={`${testId}-panel`}
          style={{ left: Math.max(4, anchor.left + anchor.width / 2 - 70), top: anchor.bottom + 4 }}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('.cad-tool-btn')) setAnchor(null);
          }}
        >
          {children}
        </div>
      )}
    </>
  );
};

interface RibbonProps {
  doc: CadDocument;
  activeCommand: string | null;
  lispCommands?: Record<string, string>;
  /** Effective aliases (user-wide + drawing). Falls back to `doc.customAliases`. */
  customAliases?: Record<string, string>;
  canUndo: boolean;
  canRedo: boolean;
  theme: 'dark' | 'light';
  uiLang?: AppLanguage;
  defaultDrawingFormat: DefaultDrawingFormat;
  activeSaveFormat: DefaultDrawingFormat;
  showPropsPanel: boolean;
  showLayersPanel: boolean;
  showAiPanel: boolean;
  aiEnabled?: boolean;
  /** Local AI-agent (MCP) support compiled in: shows "AI Agent" on the Tools tab and in the File menu. */
  onOpenAgentConnect?: () => void;
  showPreviewFeatures?: boolean;
  hiddenRibbonTabs?: readonly RibbonTabId[];
  onUpdateHiddenRibbonTabs?: (hiddenTabs: RibbonTabId[]) => void;
  quickMeasureActive: boolean;
  /** Academy Mode (Preview) is on: the View → Academy button shows as active. */
  academyMode?: boolean;
  onToggleAcademy?: () => void;
  /** The Quick Bar (Preview) is shown below the Ribbon. */
  quickBandShown?: boolean;
  /** The QuickCalc tool panel is open. */
  quickCalcOpen?: boolean;
  /** Opens QuickCalc, or closes it when it is already open (same state as its ✕ and Esc). */
  onToggleQuickCalc: () => void;
  onRunCommand: (cmd: string) => void;
  /** A tool button with its own action (a dialog, an export) was clicked; `cmd` is the command it stands for. */
  onToolButton?: (cmd: string) => void;
  onUndo: () => void;
  /** Why Undo has nothing left when this drawing's oldest steps were dropped (tooltip of the disabled button). */
  undoExhaustedHint?: string;
  onRedo: () => void;
  onNewBlank: (units?: CadUnit) => void;
  onNewFromTemplate?: (id: DrawingTemplateId) => void;
  onOpenTemplateFile?: () => void;
  /** The template the start-drawing choice opens (marked in File → New from Template). */
  startTemplateId?: DrawingTemplateId | null;
  onLoadSample: (which: 'floorplan' | 'flange') => void;
  onOpenFile: () => void;
  /** File ▾: Recent Drawings and own templates (browser edition). */
  fileMenuRecent?: (close: () => void) => React.ReactNode;
  fileMenuMyTemplates?: (close: () => void) => React.ReactNode;
  onSaveProject: () => void;
  onOpenSaveAs: () => void;
  onSaveAll: () => void;
  onSaveAllToFolder: () => void;
  onOpenBatchPdf: () => void;
  onOpenBatchExport: () => void;
  onOpenRenameDrawing: () => void;
  onDuplicateTab: () => void;
  onCloseActiveTab: () => void;
  onCloseOtherTabs: () => void;
  onCloseSavedTabs: () => void;
  onCloseAllTabs: () => void;
  onRestoreAutosave?: () => void;
  onDrawingVersions?: () => void;
  hasAutosave?: boolean;
  tabCount: number;
  dirtyTabCount: number;
  closableSavedTabCount: number;
  onSaveF2d: () => void;
  onExportDwg: () => void;
  onExportDxf: () => void;
  /** Output › Parts, Laser & Nesting: DXF for a laser cutter, asking about dimensions and sheets (nybegynder-emne-01). */
  onExportLaserDxf?: () => void;
  onExportSvg: () => void;
  onExportPng: () => void;
  onAttachImage: () => void;
  onImportPdf: () => void;
  onImportAi?: () => void;
  onAttachXref: () => void;
  onExportETransmit: () => void;
  onSaveTemplate: () => void;
  onToggleQuickMeasure: () => void;
  onOpenDialog: (dlg: Exclude<ActiveDialog, null>, tab?: string) => void;
  onUpdateSettings?: (patch: Partial<DrawingSettings>) => void;
  onSetCurrentLayer: (layerName: string) => void;
  /** Home › Linetype: what the selection has (or the next lines get), and the choice (stregtype-indgang-01). */
  linetypeState?: LinetypeChoiceState;
  onChooseLinetype?: (lt: LinetypeName) => void;
  onToggleTheme: () => void;
  welcomeConfirmed: boolean;
  onOpenWelcome: () => void;
  onTogglePropsPanel: () => void;
  onToggleLayersPanel: () => void;
  onToggleAiPanel: () => void;
  onZoomExtents: () => void;
  onZoomFactor: (factor: number) => void;
  appUpdate?: AppUpdateState;
  onRibbonUpdateClick?: () => void;
}

/** Home and Output may narrow their tool rows to this share of their width before they overflow (Home then shows scroll buttons).
 *  0.78: the Home button carries the full name QuickCalc, so Portuguese Home needs just under 0.8 with Linux font metrics. */
const HOME_MIN_FIT = 0.78;
// With the full Illustrator name, Insert needs up to 24% narrowing at 1280 px (French, Italian, Dutch).
const ILLUSTRATOR_MIN_FIT = 0.76;

const NEXT_BYLAYER: LinetypeChoiceState = { target: 'next', count: 0, locked: 0, value: 'BYLAYER' };

const COMPILE_ENABLE_AI = typeof __FREE2DCAD_ENABLE_AI__ !== 'undefined' ? __FREE2DCAD_ENABLE_AI__ : true;
const COMPILE_ENABLE_MCP = typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true;

export const Ribbon: React.FC<RibbonProps> = React.memo((props) => {
  const { tr, trFmt, localeRev } = useUiI18n();
  const da = props.uiLang === 'da';
  const [tab, setTab] = useState<RibbonTab>(() => getRibbonReveal()?.tab ?? 'home');
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [fileMenuAnchor, setFileMenuAnchor] = useState<DOMRect | null>(null);
  const fileMenuBtnRef = useRef<HTMLButtonElement>(null);
  const [tabMenuOpen, setTabMenuOpen] = useState(false);
  const [tabMenuPos, setTabMenuPos] = useState<{ top: number; left: number } | null>(null);
  const tabCustomizeBtnRef = useRef<HTMLButtonElement>(null);
  const tabMenuRef = useRef<HTMLDivElement>(null);
  const { doc, activeCommand, onRunCommand } = props;
  const currentLayer = getLayer(doc, doc.currentLayer);
  const showPreview = props.showPreviewFeatures === true;
  const aiEnabled = showPreview && (COMPILE_ENABLE_AI || COMPILE_ENABLE_MCP) && props.aiEnabled === true;
  const hiddenRibbonTabs = props.hiddenRibbonTabs ?? [];
  const availableTabs = useMemo(() => getVisibleRibbonTabs(showPreview), [showPreview]);
  const visibleTabs = useMemo(
    () => filterVisibleRibbonTabs(availableTabs, hiddenRibbonTabs),
    [availableTabs, hiddenRibbonTabs],
  );
  const visibleTabSet = useMemo(() => new Set<RibbonTab>(visibleTabs), [visibleTabs]);
  const hiddenAvailableCount = availableTabs.length - visibleTabs.length;
  const activeTab: RibbonTab = visibleTabs.includes(tab) ? tab : (visibleTabs[0] ?? 'home');
  const reveal = useRibbonReveal();
  useEffect(() => {
    if (!reveal) return;
    if (reveal.place === 'ribbon' && reveal.tab && visibleTabs.includes(reveal.tab)) setTab(reveal.tab);
    if (reveal.place === 'file' && fileMenuBtnRef.current) {
      setFileMenuAnchor(fileMenuBtnRef.current.getBoundingClientRect());
      setFileMenuOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.seq]);
  useEffect(() => {
    if (!visibleTabs.includes(tab)) {
      setTab(visibleTabs[0] ?? 'home');
    }
  }, [tab, visibleTabs]);
  useEffect(() => {
    if (!tabMenuOpen) return;
    const getItems = () =>
      Array.from(
        tabMenuRef.current?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? [],
      );
    const raf = requestAnimationFrame(() => {
      getItems()[0]?.focus({ preventScroll: true });
    });
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (tabMenuRef.current?.contains(target)) return;
      if (target?.closest('[data-testid="ribbon-tabs-customize-btn"]')) return;
      setTabMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setTabMenuOpen(false);
        requestAnimationFrame(() => tabCustomizeBtnRef.current?.focus({ preventScroll: true }));
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        const items = getItems();
        if (items.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        const cur = items.indexOf(document.activeElement as HTMLElement);
        let nextIdx = 0;
        if (e.key === 'ArrowDown') nextIdx = cur >= 0 ? (cur + 1) % items.length : 0;
        else if (e.key === 'ArrowUp') nextIdx = cur >= 0 ? (cur - 1 + items.length) % items.length : items.length - 1;
        else if (e.key === 'End') nextIdx = items.length - 1;
        items[nextIdx]?.focus({ preventScroll: true });
      }
    };
    const onResize = () => setTabMenuOpen(false);
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [tabMenuOpen]);
  const openTabMenuAt = (anchorX: number, anchorBottom: number) => {
    const menuWidth = 286;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const left = Math.max(8, Math.min(anchorX, vw - menuWidth - 8));
    setTabMenuPos({ top: anchorBottom + 4, left });
    setTabMenuOpen(true);
  };
  const toggleTabMenu = () => {
    if (tabMenuOpen) {
      setTabMenuOpen(false);
      return;
    }
    const rect = tabCustomizeBtnRef.current?.getBoundingClientRect();
    if (rect) {
      openTabMenuAt(rect.right - 286, rect.bottom);
    } else {
      openTabMenuAt(240, 34);
    }
  };
  const feat = (id: FeatureGroupId) => isFeatureEnabled(id, showPreview);
  const narrowRibbon = useNarrowRibbon();
  const uiLang: AppLanguage = props.uiLang ?? 'en';
  const rowRef = useRef<HTMLDivElement>(null);
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false });
  const showArrows = activeTab === 'home' && (scrollEdges.left || scrollEdges.right);
  const revealTools = activeTab === 'insert' || activeTab === 'poweredit';

  React.useLayoutEffect(() => {
    if (!revealTools) return;
    const revealFocus = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && rowRef.current?.contains(focused) && focused.matches(':focus-visible')) {
        focused.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    };
    window.addEventListener('resize', revealFocus);
    return () => window.removeEventListener('resize', revealFocus);
  }, [revealTools]);

  React.useLayoutEffect(() => {
    const strip = rowRef.current?.querySelector<HTMLElement>('.cad-ribbon-strip');
    // Output and Insert get the same measured fit: their tools (Output's Preview tools, Insert's
    // Find Blocks column) can be wider than the strip at 1280 px in some languages and with other
    // systems' font metrics. Only Home has scroll buttons.
    if (!strip || (activeTab !== 'home' && activeTab !== 'output' && activeTab !== 'insert')) return;
    const row = rowRef.current!;
    strip.scrollLeft = 0;
    let lastWidth = strip.clientWidth;
    // Narrow the tool rows a little (CSS [data-home-fit]) before adding scroll buttons.
    // Font metrics differ between systems, so this is measured, not set per window width.
    let fitAt = -1;
    let failedAt = -1;
    const reservedWidth = () => Array.from(strip.parentElement!.querySelectorAll<HTMLElement>('.home-scroll'))
      .reduce((sum, el) => sum + el.offsetWidth, 0);
    const spare = () => strip.clientWidth + reservedWidth() - strip.scrollWidth;
    const clearFit = () => {
      row.removeAttribute('data-home-fit');
      row.removeAttribute('data-home-pairs');
      row.style.removeProperty('--home-width');
    };
    const fit = () => {
      clearFit();
      fitAt = strip.clientWidth;
      failedAt = -1;
      if (spare() >= 0) return;
      const groups = Array.from(strip.children).filter(el => el.classList.contains('ribbon-group'));
      const minFit = activeTab === 'insert' && strip.querySelector('[data-ribbon-cmd="AIIMPORT"]')
        ? ILLUSTRATOR_MIN_FIT : HOME_MIN_FIT;
      let scale = parseFloat(getComputedStyle(row).getPropertyValue('--home-width')) || 1;
      for (let pass = 0; pass < 3; pass++) {
        const missing = -spare();
        if (missing <= 0) break;
        const total = groups.reduce((sum, el) => sum + el.getBoundingClientRect().width, 0);
        const next = Math.floor(scale * (total - missing) / total * 1000) / 1000 - 0.002;
        if (next < minFit) {
          // Use two rows for the tall Draw and Annotate buttons before compressing
          // labels beyond the fit limit. Keep the normal layout on narrow screens.
          if (activeTab !== 'home' || window.innerWidth <= 1260 || row.hasAttribute('data-home-pairs')) break;
          row.setAttribute('data-home-pairs', '');
          continue;
        }
        scale = next;
        row.setAttribute('data-home-fit', '');
        row.style.setProperty('--home-width', String(scale));
      }
      if (spare() < 0) {
        clearFit();
        failedAt = strip.scrollWidth;
      }
    };
    const update = (refit = true) => {
      if (refit && (strip.clientWidth !== fitAt
        || (failedAt < 0 ? spare() < 0 : strip.scrollWidth !== failedAt))) fit();
      // Count the space the arrows would give back, so they disappear once Home fits.
      const reserved = strip.parentElement!.querySelectorAll<HTMLElement>('.home-scroll');
      const available = strip.clientWidth + Array.from(reserved).reduce((sum, el) => sum + el.offsetWidth, 0);
      const overflow = strip.scrollWidth > available;
      // A width change can hide the current keyboard target without a focus event.
      // Leave manual scrolling alone when the width has not changed.
      const focused = document.activeElement;
      if (lastWidth !== strip.clientWidth) {
        lastWidth = strip.clientWidth;
        const group = focused?.closest<HTMLElement>('.ribbon-group');
        if (overflow && group?.parentElement === strip && focused instanceof HTMLElement) {
          const target = group.clientWidth <= lastWidth ? group : focused;
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }
      if (!overflow && reserved.length && (focused === reserved[0] || focused === reserved[1])) {
        // The focused arrow is about to disappear. Stay at the same end of Home.
        const tools = strip.querySelectorAll<HTMLButtonElement>('button:enabled');
        tools[focused === reserved[0] ? 0 : tools.length - 1]?.focus({ preventScroll: true });
      }
      const left = overflow && strip.scrollLeft > 0.5;
      const right = overflow && strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 0.5;
      // Keep boundary groups in the tab order, but don't leave half a button clickable.
      const bounds = strip.getBoundingClientRect();
      for (const group of strip.children) {
        const rect = group.getBoundingClientRect();
        const cut = rect.left < bounds.left - 0.5 || rect.right > bounds.right + 0.5;
        group.toggleAttribute('data-home-clipped', activeTab === 'home' && overflow && cut && rect.width <= strip.clientWidth);
      }
      setScrollEdges(prev => prev.left === left && prev.right === right ? prev : { left, right });
    };
    const refresh = () => update();
    const scrolled = () => update(false);
    const observer = new ResizeObserver(refresh);
    window.addEventListener('resize', refresh);
    observer.observe(strip);
    for (const group of strip.children) observer.observe(group);
    strip.addEventListener('scroll', scrolled);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', refresh);
      strip.removeEventListener('scroll', scrolled);
      for (const group of strip.children) group.removeAttribute('data-home-clipped');
      clearFit();
      strip.scrollLeft = 0;
    };
  }, [activeTab, showPreview, uiLang, localeRev]);

  const scrollHome = (side: 'left' | 'right') => {
    const strip = rowRef.current?.querySelector<HTMLElement>('.cad-ribbon-strip');
    if (!strip || !scrollEdges[side]) return;
    const left = side === 'left';
    const groups = Array.from(strip.children);
    const end = strip.scrollWidth - strip.clientWidth;
    const start = strip.getBoundingClientRect().left - strip.scrollLeft;
    // Jump only if the two end views together expose every complete group.
    const covered = groups.every(group => {
      const box = group.getBoundingClientRect();
      return box.right - start <= strip.clientWidth + 0.5 || box.left - start >= end - 0.5;
    });
    if (covered) {
      strip.scrollLeft = left ? 0 : end;
    } else {
      const widest = Math.max(...groups.map(el => el.clientWidth));
      strip.scrollBy((left ? -1 : 1) * Math.max(80, strip.clientWidth - widest), 0);
    }
  };

  const scrollButton = (side: 'left' | 'right') => {
    const left = side === 'left';
    const label = left ? tr('Scroll ribbon left') : tr('Scroll ribbon right');
    return (
      <button type="button" className="home-scroll" data-testid={'home-scroll-' + side}
        aria-label={label} title={label} aria-disabled={!scrollEdges[side]}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          event.stopPropagation();
          scrollHome(event.key === 'ArrowLeft' ? 'left' : 'right');
        }}
        onClick={event => {
          if (event.detail > 0) event.currentTarget.blur();
          scrollHome(side);
        }}>
        <svg width="16" height="22" viewBox="0 0 16 22" fill="none" stroke="currentColor"
          strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={left ? 'M11 4 4 11l7 7' : 'M5 4l7 7-7 7'} />
        </svg>
      </button>
    );
  };
  const toolCtx = useMemo(
    () => ({
      activeCommand,
      uiLang,
      localeRev,
      customAliases: props.customAliases ?? doc.customAliases,
      lispCommands: props.lispCommands,
      onRunCommand,
      onToolButton: props.onToolButton,
    }),
    [activeCommand, uiLang, localeRev, props.customAliases, doc.customAliases, props.lispCommands, onRunCommand, props.onToolButton],
  );
  const openPlot = () => {
    props.onToolButton?.('PLOT');
    props.onOpenDialog('plot');
  };
  const toggleLayers = () => {
    if (!props.showLayersPanel) props.onToolButton?.('LAYER');
    props.onToggleLayersPanel();
  };
  const toggleFileMenu = () => {
    const anchor = fileMenuBtnRef.current?.getBoundingClientRect() ?? null;
    setFileMenuOpen((prev) => {
      const next = !prev;
      if (next && anchor) setFileMenuAnchor(anchor);
      return next;
    });
  };

  return (
    <RibbonToolContext.Provider value={toolCtx}>
    <header className="cad-header">
      {/* Top Title & Quick Access Bar */}
      <div
        className="cad-topbar"
        onFocus={(e) => {
          if (e.target instanceof HTMLElement) e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }}
      >
        <div className="cad-brand">
          <span className="cad-logo-badge" aria-hidden="true">
            <svg viewBox="0 0 48 48" focusable="false">
              <path fill="currentColor" fillRule="evenodd" d="M10 7h17l11 11v12L27 41H10V7zm6.5 6.5v21h8.8l6.2-6.2v-8.6l-6.2-6.2H16.5Z" />
              <path className="cad-logo-accent" d="M24 19l5 5-5 5-5-5 5-5Z" />
              <path className="cad-logo-accent" d="M8 44h32v2H8v-2Zm0-2h2v4H8v-4Zm30 0h2v4h-2v-4Z" />
            </svg>
          </span>
          <strong className="cad-brand-name">Desk2D</strong>
          <span className="cad-license-pill" title={tr("Strictly 2D CAD — Native DWG/DXF/SVG/Vector-PDF & Custom 2D Kernel")}>
            {tr("2D CAD · DWG/DXF")}
          </span>
        </div>

        <div className="cad-qat">
          <button
            ref={fileMenuBtnRef}
            type="button"
            data-testid="ribbon-file-menu"
            className={`qat-btn qat-file-btn ${fileMenuOpen ? 'active' : ''}`}
            aria-haspopup="menu"
            aria-expanded={fileMenuOpen}
            onClick={toggleFileMenu}
            title={
              tr("File Actions: Save As, Save All, Export All as PDF/ZIP, Close All…")
            }
          >
            <TopbarLabel>{tr("File ▾")}</TopbarLabel>
          </button>
          <span className="qat-sep" />
          <RibbonHintButton
            hintCmd="NEW"
            data-testid="ribbon-new"
            className="qat-btn"
            onClick={() => props.onNewBlank()}
            title={`${trFmt('New blank {format} drawing', { format: props.defaultDrawingFormat.toUpperCase() })} (${tr('Ctrl+N in the app · Alt+N in the browser')})`}
          >
            <TopbarLabel>{tr("+ New")}</TopbarLabel>
          </RibbonHintButton>
          <button
            type="button"
            data-testid="ribbon-open" data-help-cmd="OPEN"
            className="qat-btn"
            onClick={(e) => {
              props.onOpenFile();
              if (e.detail > 0) e.currentTarget.blur();
            }}
            title={tr("Open .dwg, .dxf, or .f2d files (Ctrl+O — supports multi-select)")}
          >
            <CadIcon name="OPEN" size={14} /> <TopbarLabel>{tr("Open", "action")}</TopbarLabel>
          </button>
          <RibbonHintButton
            hintCmd="SAVE"
            data-testid="ribbon-save"
            className="qat-btn"
            onClick={props.onSaveProject}
            title={trFmt('Save .{format} drawing (Ctrl+S)', { format: props.activeSaveFormat })}
          >
            <CadIcon name="SAVE" size={14} /> <TopbarLabel>{tr("Save")}</TopbarLabel>
          </RibbonHintButton>
          <RibbonHintButton
            hintCmd="DWGOUT"
            data-testid="ribbon-dwg"
            className="qat-btn"
            onClick={props.onExportDwg}
            title={tr("Export binary .dwg drawing (DWGOUT)")}
          >
            <TopbarLabel>DWG</TopbarLabel>
          </RibbonHintButton>
          <RibbonHintButton
            hintCmd="PLOT"
            data-testid="ribbon-pdf"
            className="qat-btn"
            onClick={openPlot}
            title="Plot / Vector PDF (Ctrl+P)"
          >
            <CadIcon name="PLOT" size={14} /> <TopbarLabel>PDF</TopbarLabel>
          </RibbonHintButton>
          <span className="qat-sep" />
          <RibbonHintButton
            hintCmd="U"
            hintLabel={props.undoExhaustedHint ?? 'Undo'}
            data-testid="ribbon-undo"
            className="qat-btn"
            aria-label={tr("Undo")}
            disabled={!props.canUndo}
            onClick={props.onUndo}
          >
            <CadIcon name="UNDO" size={14} />
          </RibbonHintButton>
          <RibbonHintButton
            hintCmd="REDO"
            hintLabel="Redo"
            data-testid="ribbon-redo"
            className="qat-btn"
            aria-label={tr("Redo")}
            disabled={!props.canRedo}
            onClick={props.onRedo}
          >
            <CadIcon name="REDO" size={14} />
          </RibbonHintButton>
        </div>

        {/* Ribbon Tabs */}
        <nav
          className="cad-ribbon-tabs"
          aria-label={tr("Ribbon Tabs")}
          onContextMenu={(e) => {
            if (!props.onUpdateHiddenRibbonTabs) return;
            e.preventDefault();
            const navRect = e.currentTarget.getBoundingClientRect();
            openTabMenuAt(e.clientX, navRect.bottom);
          }}
        >
          <div
            className="cad-ribbon-tablist"
            role="tablist"
            aria-label={tr("Ribbon Tabs")}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
              const list = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
              if (list.length === 0) return;
              const cur = list.indexOf(e.target as HTMLButtonElement);
              if (cur < 0) return;
              e.preventDefault();
              let nextIdx = cur;
              if (e.key === 'ArrowLeft') nextIdx = (cur - 1 + list.length) % list.length;
              else if (e.key === 'ArrowRight') nextIdx = (cur + 1) % list.length;
              else if (e.key === 'Home') nextIdx = 0;
              else if (e.key === 'End') nextIdx = list.length - 1;
              const nextBtn = list[nextIdx];
              const nextTab = nextBtn?.getAttribute('data-ribbon-tab') as RibbonTab | null;
              if (nextTab) setTab(nextTab);
              nextBtn?.focus();
            }}
          >
            {visibleTabs.map((t) => {
              const lbl = getRibbonTabLabel(t, uiLang);
              return (
                <RibbonTabButton
                  key={t}
                  tab={t}
                  label={lbl}
                  activeTab={activeTab}
                  visibleTabs={visibleTabs}
                  showPreview={showPreview}
                  aiEnabled={aiEnabled}
                  onSelect={setTab}
                />
              );
            })}
          </div>
          {props.onUpdateHiddenRibbonTabs && (
            <button
              ref={tabCustomizeBtnRef}
              type="button"
              data-testid="ribbon-tabs-customize-btn"
              className={`ribbon-tabs-customize-btn ${tabMenuOpen ? 'active' : ''} ${hiddenAvailableCount > 0 ? 'has-hidden' : ''}`}
              aria-haspopup="menu"
              aria-expanded={tabMenuOpen}
              aria-label={tUi('ribbon.customize.buttonTitle', uiLang)}
              title={
                hiddenAvailableCount > 0
                  ? `${tUi('ribbon.customize.buttonTitle', uiLang)} (${hiddenAvailableCount} ${tr("hidden")})`
                  : tUi('ribbon.customize.buttonTitle', uiLang)
              }
              onClick={toggleTabMenu}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <line x1="2.5" y1="4" x2="13.5" y2="4" />
                <circle cx="5.5" cy="4" r="1.5" fill="currentColor" stroke="none" />
                <line x1="2.5" y1="8" x2="13.5" y2="8" />
                <circle cx="10.5" cy="8" r="1.5" fill="currentColor" stroke="none" />
                <line x1="2.5" y1="12" x2="13.5" y2="12" />
                <circle cx="6.5" cy="12" r="1.5" fill="currentColor" stroke="none" />
              </svg>
              {hiddenAvailableCount > 0 && (
                <span className="ribbon-customize-dot" data-testid="ribbon-tabs-hidden-count" aria-hidden="true">
                  +{hiddenAvailableCount}
                </span>
              )}
            </button>
          )}
        </nav>

        <div className="cad-topbar-right">
          <select
            className="sample-select"
            value=""
            onChange={(e) => {
              const val = e.target.value;
              if (isDrawingTemplateId(val)) {
                if (props.onNewFromTemplate) {
                  props.onNewFromTemplate(val);
                } else if (val === 'floorplan' || val === 'flange') {
                  props.onLoadSample(val);
                } else if (val === 'blank-mm') {
                  props.onNewBlank('mm');
                } else if (val === 'blank-in') {
                  props.onNewBlank('in');
                }
              }
            }}
            title={tr("Open Sample Drawing or Blank Template")}
          >
            <option value="" disabled>
              {tr("Drawings…")}
            </option>
            <optgroup label={tr("Blank Templates")}>
              {BLANK_DRAWING_TEMPLATES.map((tpl) => (
                <option key={tpl.id} value={tpl.id} title={tr(tpl.description)}>
                  {tr(tpl.label)}
                </option>
              ))}
            </optgroup>
            <optgroup label={tr("Sample Drawings")}>
              {SAMPLE_DRAWING_TEMPLATES.map((tpl) => (
                <option key={tpl.id} value={tpl.id} title={tr(tpl.description)}>
                  {tr(tpl.label)}
                </option>
              ))}
            </optgroup>
          </select>
          <button type="button" className="qat-btn" onClick={props.onToggleTheme} title={tr("Toggle Dark/Light Canvas Theme")}>
            <TopbarLabel>{props.theme === 'dark' ? '☀ ' + tr('Light') : '☾ ' + tr('Dark')}</TopbarLabel>
          </button>
          {props.appUpdate && hasActionableAppUpdate(props.appUpdate) && (
            <button
              type="button"
              data-testid="ribbon-update-btn"
              className={`qat-btn qat-update-btn ${props.appUpdate.status === 'ready-to-restart' ? 'ready' : ''}`}
              onClick={() => (props.onRibbonUpdateClick ? props.onRibbonUpdateClick() : props.onOpenDialog('update'))}
              title={props.appUpdate.updateSource === 'store' && canDirectRestartAppUpdate(props.appUpdate)
                ? (props.appUpdate.installOnExitArmed
                  ? (tr("Update now or keep working to install when you close Desk2D."))
                  : (tr("Install from Microsoft Store and restart Desk2D.")))
                : `${tUi(canDirectRestartAppUpdate(props.appUpdate) ? 'update.btn.restartTooltip' : 'update.btn.tooltip', uiLang)}${props.appUpdate.availableVersion ? ` (v${props.appUpdate.availableVersion})` : ''}`}
            >
              {props.appUpdate.status === 'downloading'
                ? `↓ ${props.appUpdate.downloadProgress !== null ? `${props.appUpdate.downloadProgress}%` : '…'}`
                : props.appUpdate.status === 'installing'
                  ? `↻ ${tUi('update.btn.installing', uiLang)}`
                  : props.appUpdate.status === 'ready-to-restart'
                    ? props.appUpdate.updateSource === 'store'
                      ? (tr("↻ Update and restart"))
                      : `↻ ${tUi('update.btn.restart', uiLang)}`
                    : props.appUpdate.availableVersion
                      ? `↑ v${props.appUpdate.availableVersion}`
                      : `↑ ${tUi('update.btn.available', uiLang)}`}
            </button>
          )}
          <RibbonHintButton
            hintCmd="OPTIONS"
            data-testid="ribbon-settings"
            className="qat-btn"
            onClick={() => props.onOpenDialog('units')}
            title="Settings: Default DWG/DXF File Type, Units & Preferences (OPTIONS)"
          >
            <TopbarLabel>{tr("⚙ Settings")}</TopbarLabel>
          </RibbonHintButton>
          <RibbonHintButton
            hintCmd="HELP"
            data-testid="ribbon-help"
            className="qat-btn"
            onClick={() => props.onOpenDialog('help')}
            title="Commands & Keyboard Shortcuts (F1)"
          >
            <TopbarLabel>{tr("? Help")}</TopbarLabel>
          </RibbonHintButton>
          <RibbonHintButton
            hintCmd="FEEDBACK"
            data-testid="ribbon-feedback"
            className="qat-btn"
            onClick={() => props.onOpenDialog('feedback')}
            title="Report a Bug or Request a Feature with Diagnostics (FEEDBACK / BUG)"
          >
            <TopbarLabel>{tr("⚑ Feedback")}</TopbarLabel>
          </RibbonHintButton>
        </div>
        {aiEnabled && (
          <RibbonHintButton
            hintCmd="AICHAT"
            suppressHintOnClick={props.showAiPanel}
            data-testid="ribbon-ai"
            className={`qat-btn qat-ai-btn ${props.showAiPanel ? 'active' : ''}`}
            onClick={props.onToggleAiPanel}
            title="AI Chat (AICHAT)"
            aria-label="AI Chat"
          >
            {tr("✦ AI")}
          </RibbonHintButton>
        )}
      </div>

      {/* Ribbon Content Strip */}
      <div className="ribbon-row" lang={uiLang} ref={rowRef} onFocusCapture={event => {
        if ((showArrows || activeTab === 'annotate' || revealTools) && event.target instanceof HTMLElement && event.target.matches(':focus-visible')) {
          const group = event.target.closest('.ribbon-group');
          if (!group) return;
          const target = !revealTools && group.clientWidth <= group.parentElement!.clientWidth ? group : event.target;
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }}>
      {showArrows && scrollButton('left')}
      <div className="cad-ribbon-strip">
        {activeTab === 'home' && (
          <>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <ToolBtn cmd="LINE" label="Line" large />
                <ToolBtn cmd="PLINE" label="Pline" large />
                <ToolBtn cmd="CIRCLE" label="Circle" large />
                <ToolBtn cmd="ARC" label="Arc" large />
                <div className="ribbon-col">
                  <ToolBtn cmd="RECTANG" label="Rect" />
                  <ToolBtn cmd="POLYGON" label="Polygon" />
                  <ToolBtn cmd="ELLIPSE" label="Ellipse" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="SPLINE" label="Spline" />
                  <ToolBtn cmd="HATCH" label="Hatch" />
                  <ToolBtn cmd="POINT" label="Point" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="MLINE" label="MLine" icon="PLINE" />
                  <ToolBtn cmd="BOUNDARY" label="Boundary" icon="RECTANG" />
                  <ToolBtn cmd="WIPEOUT" label="Wipeout" icon="RECTANG" />
                </div>
              </div>
              <RibbonSlideOut
                title={tr("Draw · More curves")}
                testId="ribbon-draw-more"
                hint={tr(feat('regions_boolean_curves')
                  ? 'More curves: Donut, XLine, Ray, Freehand, CV Spline, Ellip Arc, Blend, Spiral'
                  : 'More curves: Donut, XLine, Ray')}
              >
                <ToolBtn cmd="DONUT" label="Donut" />
                <ToolBtn cmd="XLINE" label="XLine" />
                <ToolBtn cmd="RAY" label="Ray" />
                {feat('regions_boolean_curves') && (
                  <>
                    <ToolBtn cmd="SKETCH" label="Freehand" icon="SPLINE" title="Freehand sketch: hold the mouse button and drag; the stroke is smoothed into a polyline (SKETCH)" />
                    <ToolBtn cmd="SPLINECV" label="CV Spline" icon="SPLINE" title="Control-point spline: the curve is pulled towards the points but does not pass through them — unlike Spline, which passes through every point (SPLINECV)" />
                    <ToolBtn cmd="ELLIPSEARC" label="Ellip Arc" icon="ELLIPSE" title="Elliptical arc: part of an ellipse — centre, axes, then start and end (ELLIPSEARC)" />
                    <ToolBtn cmd="BLEND" label="Blend" icon="SPLINE" title="Blend: smooth transition between open curve ends, with the option to join them into one polyline (BLEND)" />
                    <ToolBtn cmd="SPIRAL" label="Spiral" icon="ARC" title="Flat 2D spiral: centre, inner and outer radius; choose turns and direction (SPIRAL)" />
                  </>
                )}
              </RibbonSlideOut>
            </div>

            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <div className="ribbon-col">
                  <ToolBtn cmd="MOVE" label="Move" />
                  <ToolBtn cmd="COPY" label="Copy" />
                  <ToolBtn cmd="STRETCH" label="Stretch" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="ROTATE" label="Rotate" />
                  <ToolBtn cmd="MIRROR" label="Mirror" />
                  <ToolBtn cmd="SCALE" label="Scale" />
                </div>
                {/* Keep the point tools in adjacent columns and BREAK immediately before TRIM. */}
                <div className="ribbon-col">
                  <ToolBtn cmd="MEASURE" label={trUi('Measure', props.uiLang, 'ribbon')} icon="POINT" title={trUi('Place points at fixed intervals along an object', props.uiLang, 'cmdDesc')} />
                  {feat('regions_boolean_curves') && (
                    <>
                      <ToolBtn cmd="UNION" label="Union" icon="JOIN" title="Union: combine closed shapes into one region (UNION)" />
                      <ToolBtn cmd="SUBTRACT" label="Subtract" icon="TRIM" title="Subtract: pick the shape to cut FROM first, then the hole(s) (SUBTRACT)" />
                    </>
                  )}
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="BREAK" label="Break" title="Break a line, polyline, circle, arc, ellipse, or spline between two picked points" />
                  <ToolBtn cmd="ALIGN" label="Align" icon="ROTATE" title={trBi('Align objects using two pairs of points', 'Juster objekter med to punktpar', props.uiLang)} />
                  <ToolBtn cmd="DIVIDE" label="Divide" icon="POINT" title="Place evenly spaced points along a curve without cutting it" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="TRIM" label="Trim" />
                  <ToolBtn cmd="EXTEND" label="Extend" />
                  <ToolBtn cmd="OFFSET" label="Offset" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="FILLET" label="Fillet" />
                  <ToolBtn cmd="CHAMFER" label="Chamfer" />
                  <ToolBtn cmd="ARRAY" label="Array" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="JOIN" label="Join" />
                  <ToolBtn cmd="EXPLODE" label="Explode" />
                  <ToolBtn cmd="LENGTHEN" label="Length" icon="EXTEND" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="MATCHPROP" label="Match" />
                  <ToolBtn cmd="OVERKILL" label="Overkill" icon="TRIM" />
                  <ToolBtn cmd="ERASE" label="Erase" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="DRAWORDER" homeWord={uiLang === 'nl' ? 'Teken-volgorde' : 'Zeichnungs-reihenfolge'} label="Draw Order" title="Put the selected objects in front of or behind other objects: Front, Back, Above objects or Under objects (DRAWORDER). Also on the right-click menu." />
                </div>
              </div>
              <RibbonSlideOut title={tr("Modify · Calibrate Scale")} testId="ribbon-powerscale" hint={tr('Pick two points and enter their true distance')}>
                <ToolBtn cmd="CALIBRATE" label="Calibrate Scale" icon="SCALE" title="Scale selected objects using two reference points and a known distance (CALIBRATE)" />
              </RibbonSlideOut>
            </div>

            {/* Floor plan: walls, doors/windows, openings and room tags in the order an architect uses them. After Modify, so Draw and Modify stay whole at the left end. */}
            <div className="ribbon-group ribbon-floor-plan" data-testid="ribbon-group-floor-plan">
              <div className="ribbon-group-body">
                <ToolBtn cmd="MLINE" label="Wall" icon="WALL" large
                  title="Draw walls as a double line (MLINE): type W and the wall thickness, e.g. 150, then click the corners; C closes the room" />
                {feat('symbol_library') && (
                  <div className="ribbon-col">
                    <ToolBtn cmd="TOOLPALETTES" label="Door / Window" icon="DOORSYMBOL"
                      title="Open the Symbol Library on Doors & Windows and place a door or window on the wall"
                      onClick={() => {
                        requestSymbolLibraryCategory('Architectural');
                        onRunCommand('TOOLPALETTES');
                      }} />
                    <ToolBtn cmd="WALLOPENING" label="Wall Opening" title="Set a door/window into a wall and cut the opening (click the door; the wall is found automatically)" />
                    <ToolBtn cmd="ROOMTAG" label="Room Area Tag" title="Click inside rooms to tag name + area (type a name like Kitchen first)" />
                  </div>
                )}
              </div>
              <div className="ribbon-group-title">{tr("Floor Plan")}</div>
            </div>

            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <ToolBtn cmd="TEXT" label="Text" large />
                <ToolBtn cmd="DIMLINEAR" label="Dim" large />
                <div className="ribbon-col">
                  <ToolBtn cmd="LEADER" homeWord="Führungs-linie" label="Leader" />
                  {feat('advanced_annotate_gdt') && (
                    <ToolBtn cmd="TABLE" label="Table" icon="ARRAY" onClick={() => props.onOpenDialog('table')} />
                  )}
                  <ToolBtn cmd="FIND" label="Find" icon="TEXT" onClick={() => props.onOpenDialog('find')} />
                </div>
              </div>
              <div className="ribbon-group-title">{tr("Annotate")}</div>
            </div>

            <div className="ribbon-group">
              <div className="ribbon-group-body layer-quick-panel">
                <RibbonHintButton
                  hintCmd="LAYER"
                  hintLabel="Layers"
                  suppressHintOnClick={props.showLayersPanel}
                  className={`cad-tool-btn large ${props.showLayersPanel ? 'active' : ''}`}
                  onClick={toggleLayers}
                  data-dock-toggle="layers"
                >
                  <CadIcon name="LAYER" size={18} />
                  <span>{tr("Layers")}</span>
                </RibbonHintButton>
                <div className="layer-quick-col">
                  <label className="mini-label" htmlFor="ribbon-current-layer">
                    {tr("Current Layer")}
                    {currentLayer.locked && <CadIcon name="LAYLCK" size={12} />}
                  </label>
                  <select
                    id="ribbon-current-layer"
                    className="layer-dropdown"
                    aria-label={tr("Current Layer")}
                    value={currentLayer.name}
                    onChange={(e) => props.onSetCurrentLayer(e.target.value)}
                  >
                    {doc.layers.map((l) => (
                      <option key={l.name} value={l.name}>
                        ● {l.name} {l.locked ? tr('(Locked)') : ''} {l.frozen ? '❄' : ''} {!l.visible ? tr('(Off)') : ''}
                      </option>
                    ))}
                  </select>
                  <div className="mini-row">
                    <RibbonHintButton
                      hintCmd="BLOCK"
                      hintLabel="Create Block"
                      keepWhileActive
                      className="mini-btn"
                      onClick={() => onRunCommand('BLOCK')}
                    >
                      {tr("+ Block")}
                    </RibbonHintButton>
                    <RibbonHintButton
                      hintCmd="INSERT"
                      hintLabel="Insert Block"
                      keepWhileActive
                      className="mini-btn"
                      onClick={() => onRunCommand('INSERT')}
                    >
                      {tr("Insert")}
                    </RibbonHintButton>
                  </div>
                </div>
                <LinetypePicker
                  state={props.linetypeState ?? NEXT_BYLAYER}
                  layerLinetype={getLayer(doc, doc.currentLayer)?.linetype ?? 'CONTINUOUS'}
                  onChoose={(lt) => props.onChooseLinetype?.(lt)}
                />
              </div>
              <div className="ribbon-group-title">{tr("Layers & Blocks")}</div>
            </div>

            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <div className="ribbon-col">
                  <ToolBtn cmd="DIST" label="Dist" />
                  <ToolBtn cmd="AREA" label="Area" />
                  <ToolBtn cmd="CAL" label="QuickCalc" icon="DIST" open={props.quickCalcOpen} suppressHintOnClick={props.quickCalcOpen} onClick={props.onToggleQuickCalc} />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="GROUP" label="Group" icon="BLOCK" />
                  <ToolBtn cmd="UNGROUP" label="Ungrp" icon="EXPLODE" />
                  <ToolBtn cmd="QSELECT" label="QSelect" />
                </div>
              </div>
              <div className="ribbon-group-title">{tr("Utilities")}</div>
            </div>
          </>
        )}

        {activeTab === 'insert' && (
          <>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                {feat('symbol_library') && (
                  <>
                    <ToolBtn cmd="TOOLPALETTES" label="Symbol Library" icon="BLOCK" large />
                    <div className="ribbon-col">
                      <ToolBtn cmd="SCALEBAR" label="Scale bar" />
                      <ToolBtn cmd="NORTHARROW" label="North arrow" />
                    </div>
                  </>
                )}
                {feat('advanced_blocks_xref') ? (
                  <>
                    <div className="ribbon-col">
                      <ToolBtn cmd="INSERT" label="Insert Block" />
                      <ToolBtn cmd="BLOCK" label="Create Block" />
                      <ToolBtn cmd="WBLOCK" label="WBlock" icon="SAVE" />
                    </div>
                    <div className="ribbon-col">
                      <ToolBtn cmd="BEDIT" label="Block Editor" icon="BLOCK" />
                      <ToolBtn cmd="DYNBLOCKEDITOR" label="Add Grips" icon="BLOCK" />
                      <ToolBtn cmd="RENAMEANONBLOCKS" label="Name Blocks" icon="BLOCK" />
                    </div>
                    <div className="ribbon-col">
                      <ToolBtn cmd="ATTDEF" label="Add Field" icon="TEXT" />
                      <ToolBtn cmd="ATTEDIT" label="Edit Values" icon="TEXT" />
                      <ToolBtn cmd="ATTSYNC" label="Sync Fields" icon="TEXT" />
                    </div>
                    <div className="ribbon-col">
                      <ToolBtn cmd="RENAME" label="Rename" icon="BLOCK" desc="Give a block, layer or style a new name" />
                      {feat('find_blocks') && (
                        <ToolBtn cmd="FINDBLOCKS" label="Find Blocks" icon="BLOCK" desc="Turn repeated loose geometry into one block" />
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <ToolBtn cmd="INSERT" label="Insert Block" large />
                    <ToolBtn cmd="BLOCK" label="Create Block" large />
                    <div className="ribbon-col">
                      <ToolBtn cmd="EXPLODE" label="Explode" />
                      <ToolBtn cmd="RENAME" label="Rename" icon="BLOCK" desc="Give a block, layer or style a new name" />
                      {feat('find_blocks') && (
                        <ToolBtn cmd="FINDBLOCKS" label="Find Blocks" icon="BLOCK" desc="Turn repeated loose geometry into one block" />
                      )}
                    </div>
                  </>
                )}
              </div>
              <div className="ribbon-group-title">
                {feat('symbol_library') ? tr('Blocks & Symbols', 'ribbonGroup') : tr('Blocks')} ({Object.keys(doc.blocks).length})
              </div>
            </div>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <ToolBtn cmd="HATCH" label="Hatch" large />
                {feat('regions_boolean_curves') && (
                  <>
                    <ToolBtn cmd="GRADIENT" label="Gradient" icon="HATCH" large title="Gradient fill: click inside an area; same area detection and settings dialog as Hatch (GRADIENT)" />
                    <ToolBtn cmd="SUPERHATCH" label="SuperHatch" icon="HATCH" large title="SuperHatch: fill an area with items — tiles, paving, plants or your own geometry — and get a count (SUPERHATCH)" />
                    <ToolBtn cmd="REGION" label="Region" icon="RECTANG" large title="Region: turn closed shapes into filled areas you can combine and measure (REGION)" />
                    <div className="ribbon-col">
                      <ToolBtn cmd="UNION" label="Union" icon="JOIN" title="Union: combine closed shapes into one region (UNION)" />
                      <ToolBtn cmd="SUBTRACT" label="Subtract" icon="TRIM" title="Subtract: pick the shape to cut FROM first, then the hole(s) (SUBTRACT)" />
                      <ToolBtn cmd="INTERSECT" label="Intersect" icon="FILLET" title="Intersect: keep only the overlap of closed shapes (INTERSECT)" />
                    </div>
                  </>
                )}
                <div className="ribbon-col">
                  <ToolBtn cmd="BOUNDARY" label="Boundary" icon="RECTANG" />
                  <ToolBtn cmd="HATCHLEAKS" label="Hatch Leaks" icon="HATCH" title="Check open boundary gaps preventing closed hatching and mark them on the canvas (HATCHLEAKS)" />
                </div>
              </div>
              <div className="ribbon-group-title">
                {tr(feat('regions_boolean_curves') ? 'Fills & Regions' : 'Fills & Boundaries', 'ribbonGroup')}
              </div>
            </div>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                {feat('advanced_blocks_xref') ? (
                  <>
                    <div className="ribbon-col">
                      <ToolBtn cmd="XREF" label="Xrefs" icon="OPEN" onClick={() => props.onOpenDialog('xref')} />
                      <ToolBtn cmd="XATTACH" label="Attach Xref" icon="OPEN" />
                      <ToolBtn cmd="XCLIP" label="Clip Block / Xref" icon="TRIM" />
                    </div>
                    <div className="ribbon-col">
                      <ToolBtn cmd="XBIND" label="Bind Xref" icon="BLOCK" />
                      <ToolBtn cmd="PDFIMPORT" label="PDF Import" icon="PLOT" onClick={props.onImportPdf} />
                      <ToolBtn cmd="IMAGEATTACH" label="Image" icon="OPEN" onClick={props.onAttachImage} />
                    </div>
                  </>
                ) : (
                  <>
                    <ToolBtn cmd="PDFIMPORT" label="PDF Import" icon="PLOT" large onClick={props.onImportPdf} />
                    <ToolBtn cmd="IMAGEATTACH" label="Image" icon="OPEN" large onClick={props.onAttachImage} />
                  </>
                )}
                <div className="ribbon-col">
                  <ToolBtn cmd="PDFATTACH" label="PDF Attach" icon="PLOT" />
                  <ToolBtn cmd="PDFCLIP" label="PDF Clip" icon="TRIM" />
                  <ToolBtn cmd="IMAGETRACE" label="Img Trace" icon="SPLINE" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="SVGIMPORT" label="SVG Import" icon="OPEN" />
                  {feat('ai_laser_studio') && (
                    <ToolBtn cmd="AIIMPORT" label="Illustrator Import" icon="OPEN" onClick={props.onImportAi} />
                  )}
                  <ToolBtn cmd="IMPORTPOINTS" label="ASCII Pts" icon="POINT" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="STDPART" label="Parts & Steel" icon="INSERT" />
                  <ToolBtn cmd="GEAR" label="Spur Gear" icon="CIRCLE" />
                  <ToolBtn cmd="IMAGECLIP" label="Img Clip" icon="TRIM" />
                </div>
              </div>
              <div className="ribbon-group-title">
                {tr(feat('advanced_blocks_xref')
                  ? (feat('ai_laser_studio') ? 'Xref, PDF/Illustrator, Trace & Parts' : 'Xref, PDF, Trace & Parts')
                  : (feat('ai_laser_studio') ? 'PDF/Illustrator, Image, Trace & Parts' : 'PDF, Image, Trace & Parts'), 'ribbonGroup')}
              </div>
            </div>
          </>
        )}

        {activeTab === 'annotate' && (
          <>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <ToolBtn cmd="TEXT" annotateWord="Enkelt-tekst" label="Single Text" large />
                <ToolBtn cmd="MTEXT" label="MText" desc="Pick a placement point, then write multiline text" large />
                {feat('advanced_annotate_gdt') && (
                  <>
                    <ToolBtn cmd="TABLE" label="Table" icon="ARRAY" large onClick={() => props.onOpenDialog('table')} />
                    <ToolBtn cmd="TOLERANCE" label="GD&T Tol" icon="RECTANG" large onClick={() => props.onOpenDialog('tolerance')} />
                  </>
                )}
                <div className="ribbon-col">
                  <ToolBtn cmd="LEADER" annotateWord="Führungs-linie" label="Leader" />
                  {/* gruppe-navn-01: a revision cloud marks up a change, next to Leader and text (it was under Insert › Fills). */}
                  <ToolBtn cmd="REVCLOUD" label="RevCloud" />
                  {feat('advanced_annotate_gdt') && (
                    <>
                      <ToolBtn cmd="FIELD" label="Field" icon="TEXT" onClick={() => props.onOpenDialog('field')} />
                      <ToolBtn cmd="DATALINK" annotateWord="Daten-verknüpfung" label="Data Link" icon="ARRAY" />
                      <ToolBtn cmd="ARCTEXT" label="ArcText" icon="ARC" />
                    </>
                  )}
                </div>
              </div>
              <div className="ribbon-group-title">
                {tr(feat('advanced_annotate_gdt') ? 'Text, Tables & GD&T' : 'Text & Leaders', 'ribbonGroup')}
              </div>
            </div>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <div className="ribbon-col">
                  <ToolBtn cmd="SMARTDIM" label="Smart Dimension" icon="DIMLINEAR" />
                  <ToolBtn cmd="WORKINGDRAWING" annotateWord="Werkstatt-zeichnung" label="Working Drawing" icon="PLOT" hintCmd={null}
                    desc="Preview one part on a scaled sheet with dimensions, title block and hole table"
                    onClick={() => props.onOpenDialog('workingDrawing')} />
                  <ToolBtn cmd="DIMLINEAR" label="Linear" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="DIMALIGNED" annotateWord="Aus-gerichtet" label="Aligned" />
                  <ToolBtn cmd="DIMEDIT" label="Oblique" icon="DIMALIGNED" />
                  {feat('advanced_annotate_gdt') && <ToolBtn cmd="DIMSPACE" label="DimSpace" icon="DIMLINEAR" />}
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="DIMANGULAR" label="Angular" />
                  <ToolBtn cmd="DIMRADIUS" label="Radius" />
                  <ToolBtn cmd="DIMDIAMETER" annotateWord="Durch-messer" label="Diameter" />
                </div>
                <div className="ribbon-col">
                  {feat('advanced_annotate_gdt') && <ToolBtn cmd="QDIM" label="QuickDim" icon="DIMLINEAR" />}
                  <ToolBtn cmd="DIMARC" label="Arc Len" icon="ARC" />
                  <ToolBtn cmd="DIMORDINATE" label="Ordinate" icon="POINT" />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="DIMCONTINUE" label="Continue" icon="DIMLINEAR" />
                  <ToolBtn cmd="DIMBASELINE" label="Baseline" icon="DIMLINEAR" />
                  {feat('advanced_annotate_gdt') && <ToolBtn cmd="DIMJOGGED" label="Jogged" icon="DIMRADIUS" />}
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="CENTERMARK" label="CtrMark" icon="POINT" />
                  <ToolBtn cmd="CENTERLINE" label="CtrLine" icon="LINE" />
                  <ToolBtn cmd="BOLTHOLES" label="Bolt Holes" />
                </div>
              </div>
              <div className="ribbon-group-title">{tr("Dimensions & Centerlines")}</div>
            </div>
            {feat('advanced_annotate_gdt') && (
              <div className="ribbon-group">
                <div className="ribbon-group-body">
                  <div className="ribbon-col">
                    <ToolBtn cmd="DIMBREAK" annotateWord="Bemaßungs-bruch" label="Dim Break" icon="BREAK" />
                    <ToolBtn cmd="DIMINSPECT" label="Inspect Dim" icon="DIST" />
                    <ToolBtn cmd="DIMAUTOSPACE" label="Auto Space" icon="MOVE" />
                  </div>
                  <div className="ribbon-col">
                    <ToolBtn cmd="MLEADERALIGN" label="Align Leaders" icon="LEADER" />
                    <ToolBtn cmd="TCOUNT" label="Number Items" icon="MTEXT" />
                    <ToolBtn cmd="WORKSHEET" label="Worksheet" icon="ARRAY" />
                  </div>
                </div>
                <div className="ribbon-group-title">{tr("Dim, Leader & Data Tools")}</div>
              </div>
            )}
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                {feat('annotation_styles_qa') && (
                  <ToolBtn cmd="STYLE" label="Text Styles" icon="UNITS" large onClick={() => props.onOpenDialog('styles')} />
                )}
                {(feat('annotation_styles_qa') || feat('advanced_annotate_gdt')) && (
                  <div className="ribbon-col">
                    {feat('annotation_styles_qa') && <ToolBtn cmd="DIMSTYLE" annotateWord="Bemaßungs-stil" label="Dim Style" icon="DIMLINEAR" />}
                    {feat('advanced_annotate_gdt') && (
                      <>
                        <ToolBtn cmd="SECTIONSTYLE" label="Section Style" icon="HATCH" />
                        <ToolBtn cmd="STROKEFONT" label="Engrave Text" icon="PLINE" />
                      </>
                    )}
                  </div>
                )}
                <div className="ribbon-col">
                  <ToolBtn cmd="FIND" label="Find/Repl" icon="TEXT" onClick={() => props.onOpenDialog('find')} />
                  {feat('annotation_styles_qa') && (
                    <ToolBtn cmd="SPELL" annotateWord="Recht-schreibung" label="Spell" icon="TEXT" onClick={() => props.onOpenDialog('spell')} />
                  )}
                  {feat('advanced_annotate_gdt') && (
                    <ToolBtn cmd="CANNOSCALE" label={formatDrawingScale(getActiveAnnotationScale(doc))} icon="SCALE" />
                  )}
                </div>
              </div>
              <div className="ribbon-group-title">
                {tr(feat('annotation_styles_qa') || feat('advanced_annotate_gdt') ? 'Styles & QA' : 'Text Search', 'ribbonGroup')}
              </div>
            </div>
            {feat('symbol_library') && (
              <div className="ribbon-group ribbon-rooms" data-testid="ribbon-group-smart-tools">
                <div className="ribbon-group-body">
                  {/* wide screens: the wire tools; narrower than 1400 px: one button with the same tools in a slide-out.
                      Wall Opening and Room Tag live in Home › Floor Plan. */}
                  {!narrowRibbon && (
                    <div className="ribbon-smart-wide">
                      <ToolBtn cmd="MAKERAIL" large label="Make Rail" title="Name a horizontal or vertical line as an electrical rail" />
                      <div className="ribbon-col">
                        <ToolBtn cmd="WIRECONNECT" label="Connect Wire" title="Connect two pins or a rail and a pin" />
                        <ToolBtn cmd="WIREREPORT" label="Wire List" title="Wire list with CSV download — place it as a table on the drawing" />
                        <ToolBtn cmd="AUTOWIRENUM" label="Renumber" title="Renumber the wires in drawing order. Numbers you set yourself are kept unless you choose all." />
                      </div>
                    </div>
                  )}
                  {narrowRibbon && (
                    <RibbonSlideOut
                      title={tr("Wires")}
                      icon="WIRECONNECT"
                      testId="ribbon-rooms-wiring-more"
                      hint={tr("Wires")}
                    >
                      <ToolBtn cmd="MAKERAIL" label="Make Rail" title="Name a horizontal or vertical line as an electrical rail" />
                      <ToolBtn cmd="WIRECONNECT" label="Connect Wire" title="Connect two pins or a rail and a pin" />
                      <ToolBtn cmd="WIREREPORT" label="Wire List" title="Wire list with CSV download — place it as a table on the drawing" />
                      <ToolBtn cmd="AUTOWIRENUM" label="Renumber" title="Renumber the wires in drawing order. Numbers you set yourself are kept unless you choose all." />
                    </RibbonSlideOut>
                  )}
                </div>
                <div className="ribbon-group-title">{tr("Wiring")}</div>
              </div>
            )}
          </>
        )}

        {activeTab === 'parametric' && feat('parametric_constraints') && (() => {
          // Owner review 2026-12: plain names + explanatory tooltips, one place per action, Danish when the app is Danish.
          const da = props.uiLang === 'da';
          const L = (en: string, dk: string) => trBi(en, dk, props.uiLang);
          const nGeom = doc.constraints?.filter((c) => c.category === 'geometric').length ?? 0;
          const nDim = doc.constraints?.filter((c) => c.category === 'dimensional').length ?? 0;
          const kn = (kind: Parameters<typeof constraintKindName>[0]) => constraintKindName(kind, props.uiLang);
          const kh = (kind: Parameters<typeof constraintKindName>[0]) => constraintKindHelp(kind, props.uiLang);
          return (
          <>
            {feat('sketch_dimensions') && (
              <div className="ribbon-group">
                <div className="ribbon-group-body">
                  <ToolBtn
                    cmd="SKETCHDIM"
                    label={L('Sketch Dim', 'Skitsemål')}
                    icon="DIMALIGNED"
                    large
                    desc={L(
                      'Drive the shape with distances between points or parallel lines, lengths, angles, radii and diameters. Double-click a value to edit it. Only driving dimensions show ƒx.',
                      'Styr formen med afstand mellem punkter eller parallelle linjer, længde, vinkel, radius og diameter. Dobbeltklik på værdien for at ændre den. Kun styrende mål har ƒx.',
                    )}
                  />
                </div>
                <div className="ribbon-group-title">{L('Driving ƒx', 'Styrende ƒx')}</div>
              </div>
            )}
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <RibbonHintButton
                  hintCmd="CONSTRAINTINFER"
                  hintLabel={L(
                    'Live constraints: add Horizontal/Vertical/Coincident rules automatically while you draw',
                    'Live-bindinger: tilføj Vandret/Lodret/Saml punkter automatisk mens du tegner',
                  )}
                  suppressHintOnClick={Boolean(doc.settings.inferConstraints)}
                  data-testid="ribbon-live-constr"
                  className={`cad-tool-btn large ${doc.settings.inferConstraints ? 'active' : ''}`}
                  onClick={() => onRunCommand('CONSTRAINTINFER')}
                >
                  <CadIcon name="JOIN" size={20} />
                  <span>{doc.settings.inferConstraints ? L('Live: ON', 'Live: TIL') : L('Live Constr', 'Live-bind')}</span>
                </RibbonHintButton>
                <div className="ribbon-col">
                  <button
                    type="button"
                    className={`cad-tool-btn compact ${doc.settings.autoDimConstraints !== false ? 'active' : ''}`}
                    onClick={() =>
                      props.onUpdateSettings?.({ autoDimConstraints: doc.settings.autoDimConstraints === false })
                    }
                    aria-pressed={doc.settings.autoDimConstraints !== false}
                    title={L(
                      'Auto-Dim (on/off): when you type an exact length or radius while drawing, keep it as a dimension. Different from Auto Constrain, which adds shape rules to existing geometry.',
                      'Auto-mål (til/fra): når du taster en præcis længde eller radius mens du tegner, gemmes den som et mål. Forskelligt fra Auto-bind, som tilføjer formregler til eksisterende geometri.',
                    )}
                  >
                    <span>{L('Auto-Dim', 'Auto-mål')}</span>
                  </button>
                  <button
                    type="button"
                    className={`cad-tool-btn compact ${doc.settings.showConstraints !== false ? 'active' : ''}`}
                    onClick={() =>
                      props.onUpdateSettings?.({ showConstraints: doc.settings.showConstraints === false })
                    }
                    aria-pressed={doc.settings.showConstraints !== false}
                    title={L(
                      'Show/hide constraint symbols and colours (blue = free, green = fully defined, red = over-defined). Click a symbol to select it; Delete removes it.',
                      'Vis/skjul bindingssymboler og farver (blå = fri, grøn = fuldt bestemt, rød = overbestemt). Klik på et symbol for at markere det; Delete fjerner det.',
                    )}
                  >
                    <span>{L('Badges', 'Symboler')}</span>
                  </button>
                  <ToolBtn
                    cmd="DOFCHECK"
                    label={L('DOF Check', 'Tjek frihed')}
                    icon="UNITS"
                    desc={L(
                      'Lists which objects can still move (under-defined) or have too many rules (over-defined); chips select them on request',
                      'Viser hvilke objekter der stadig kan flytte sig (underbestemt) eller har for mange regler (overbestemt); knapper markerer dem, hvis du vil',
                    )}
                  />
                </div>
              </div>
              <div className="ribbon-group-title">{L('Dynamic Mode', 'Dynamisk')}</div>
            </div>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <div className="ribbon-col">
                  <ToolBtn cmd="GCCOINCIDENT" label={kn('coincident')} icon="POINT" desc={kh('coincident')} />
                  <ToolBtn cmd="GCHORIZONTAL" label={kn('horizontal')} icon="LINE" desc={kh('horizontal')} />
                  <ToolBtn cmd="GCVERTICAL" label={kn('vertical')} icon="LINE" desc={kh('vertical')} />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="GCPERPENDICULAR" label={kn('perpendicular')} icon="FILLET" desc={kh('perpendicular')} />
                  <ToolBtn cmd="GCPARALLEL" label={kn('parallel')} icon="OFFSET" desc={kh('parallel')} />
                  <ToolBtn cmd="GCTANGENT" label={kn('tangent')} icon="CIRCLE" desc={kh('tangent')} />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="GCCONCENTRIC" label={kn('concentric')} icon="CIRCLE" desc={kh('concentric')} />
                  <ToolBtn cmd="GCEQUAL" label={kn('equal')} icon="JOIN" desc={kh('equal')} />
                  <ToolBtn cmd="GCFIX" label={kn('fix')} icon="LAYER" desc={kh('fix')} />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="GCCOLLINEAR" label={kn('collinear')} icon="LINE" desc={kh('collinear')} />
                  <ToolBtn cmd="GCSYMMETRIC" label={kn('symmetric')} icon="MIRROR" desc={kh('symmetric')} />
                  <ToolBtn cmd="GCSMOOTH" label={kn('smooth')} icon="SPLINE" desc={kh('smooth')} />
                </div>
              </div>
              <div className="ribbon-group-title">{L('Shape rules', 'Formregler')} ({nGeom})</div>
            </div>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <div className="ribbon-col">
                  <ToolBtn cmd="DCDISTANCE" label={kn('distance')} icon="DIMLINEAR" desc={kh('distance')} />
                  <ToolBtn cmd="DCHORIZ" label={kn('horizontalDist')} icon="DIMLINEAR" desc={kh('horizontalDist')} />
                  <ToolBtn cmd="DCVERT" label={kn('verticalDist')} icon="DIMLINEAR" desc={kh('verticalDist')} />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="DCRADIUS" label={kn('radius')} icon="DIMRADIUS" desc={kh('radius')} />
                  <ToolBtn cmd="DCDIAMETER" label={kn('diameter')} icon="DIMDIAMETER" desc={kh('diameter')} />
                  <ToolBtn cmd="DCANGLE" label={kn('angle')} icon="DIMANGULAR" desc={kh('angle')} />
                </div>
              </div>
              <div className="ribbon-group-title">{L('Dimensions', 'Mål')} ({nDim})</div>
            </div>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <ToolBtn
                  cmd="AUTOCONSTRAINT"
                  label={L('Auto Constrain', 'Auto-bind')}
                  icon="JOIN"
                  large
                  desc={L(
                    'Adds the shape rules the selected geometry already follows (corners, horizontal, parallel …) without duplicates. Not the same as Auto-Dim.',
                    'Tilføjer de formregler den valgte geometri allerede følger (hjørner, vandret, parallel …) uden dubletter. Ikke det samme som Auto-mål.',
                  )}
                />
                <ToolBtn
                  cmd="PARAMETERS"
                  label={L('Parameters', 'Parametre')}
                  icon="UNITS"
                  large
                  onClick={() => props.onOpenDialog('parameters')}
                  desc={L(
                    'Variables (e.g. width = 120) and the list of all constraints; the drawing updates while the panel is open',
                    'Variabler (fx bredde = 120) og listen over alle bindinger; tegningen opdateres mens panelet er åbent',
                  )}
                />
                <div className="ribbon-col">
                  <ToolBtn
                    cmd="GEOMCONSTRAINT"
                    label={L('Geom Constraint', 'Formregel…')}
                    icon="FILLET"
                    onClick={() => props.onOpenDialog('constraints', 'geom')}
                    desc={L('Choose a shape rule from a list with explanations', 'Vælg en formregel fra en liste med forklaringer')}
                  />
                  <ToolBtn
                    cmd="DIMCONSTRAINT"
                    label={L('Dim Constraint', 'Mål…')}
                    icon="DIMLINEAR"
                    onClick={() => props.onOpenDialog('constraints', 'dim')}
                    desc={L(
                      'Add a dimension: a number, a variable (width) or a formula (width/2)',
                      'Tilføj et mål: et tal, en variabel (bredde) eller en formel (bredde/2)',
                    )}
                  />
                  <ToolBtn
                    cmd="DELCONSTRAINT"
                    label={L('Delete Constr', 'Slet bindinger')}
                    icon="ERASE"
                    desc={L(
                      'Removes the constraints on the objects you pick (asks before deleting all). Tip: click one symbol and press Delete.',
                      'Fjerner bindingerne på de objekter du vælger (spørger før alle slettes). Tip: klik på ét symbol og tryk Delete.',
                    )}
                  />
                </div>
              </div>
              <div className="ribbon-group-title">
                {L('Manage', 'Styr')} ({doc.constraints?.length ?? 0} · {doc.parameters?.length ?? 0} {L('var', 'var')})
              </div>
            </div>
          </>
          );
        })()}

        {activeTab === 'view' && (
          <>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <ToolBtn cmd="ZE" label="Zoom Extents" icon="ZOOM" large onClick={props.onZoomExtents} />
                <ToolBtn cmd="ZW" label="Zoom Window" icon="ZOOM" large />
                <ToolBtn cmd="VIEW" label="Named Views" icon="ZOOM" large onClick={() => props.onOpenDialog('views')} />
                <ToolBtn cmd="UCS" label="2D UCS" icon="MOVE" large />
                <div className="ribbon-col">
                  {feat('view_drafting_aids') && (
                    <>
                      <ToolBtn
                        cmd="ISOPLANE"
                        label={isoGridLabel(doc.settings.isometricSnap, doc.settings.isoplane, props.uiLang)}
                        icon="GRID"
                        title={tr("Isometric grid: each click cycles top → right → left → off. Turn on ORTHO (F8) to lock lines to 30°/90°/150°.")}
                      />
                      <ToolBtn
                        cmd="VPORTS"
                        label={splitViewLabel(doc.tiledVports, props.uiLang)}
                        icon="RECTANG"
                        title={tr("Split screen (view only): each click cycles 1 → 2 side by side → 2 stacked → 4 → 1.")}
                      />
                    </>
                  )}
                  <ToolBtn cmd="REGEN" label="Regen" />
                </div>
              </div>
              <div className="ribbon-group-title">
                {feat('view_drafting_aids') ? trBi('Navigate, UCS & Split View', 'Navigation, UCS og delt visning', props.uiLang) : trBi('Navigate & UCS', 'Navigation og UCS', props.uiLang)}
              </div>
            </div>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <RibbonHintButton
                  hintCmd="PROPERTIES"
                  hintLabel="Properties"
                  suppressHintOnClick={props.showPropsPanel}
                  className={`cad-tool-btn large ${props.showPropsPanel ? 'active' : ''}`}
                  onClick={props.onTogglePropsPanel}
                  data-dock-toggle="props"
                >
                  <CadIcon name="MATCHPROP" size={18} />
                  <span>{tr("Properties")}</span>
                </RibbonHintButton>
                <RibbonHintButton
                  hintCmd="LAYER"
                  hintLabel="Layers"
                  suppressHintOnClick={props.showLayersPanel}
                  className={`cad-tool-btn large ${props.showLayersPanel ? 'active' : ''}`}
                  onClick={toggleLayers}
                  data-dock-toggle="layers"
                >
                  <CadIcon name="LAYER" size={18} />
                  <span>{tr("Layers")}</span>
                </RibbonHintButton>
                {feat('compare_data_qa') && (
                  <ToolBtn cmd="TRACE" label="Review Trace" icon="REVCLOUD" large onClick={() => props.onOpenDialog('trace')} />
                )}
                {feat('academy_mode') && (
                  <ToolBtn
                    cmd="ACADEMY"
                    label={trBi('Academy', 'Academy', props.uiLang)}
                    icon="ACADEMY"
                    large
                    open={Boolean(props.academyMode)}
                    onClick={props.onToggleAcademy}
                    desc={trBi(
                      props.academyMode
                        ? 'Academy Mode is on: each command you start shows its short video on the right. Click to turn it off.'
                        : 'Turn on Academy Mode: each command you start shows its short video on the right.',
                      props.academyMode
                        ? 'Academy Mode er slået til: hver kommando, du starter, viser sin korte film til højre. Klik for at slå den fra.'
                        : 'Slå Academy Mode til: hver kommando, du starter, viser sin korte film til højre.',
                      props.uiLang,
                    )}
                  />
                )}
                {feat('quick_band') && (
                  <ToolBtn
                    cmd="QUICKBAR"
                    label={trBi('Quick Bar', 'Hurtigbånd', props.uiLang)}
                    icon="QUICKBAR"
                    large
                    open={Boolean(props.quickBandShown)}
                    desc={trBi(
                      props.quickBandShown
                        ? 'The Quick Bar is shown below the Ribbon. Click to hide it.'
                        : 'Show the Quick Bar below the Ribbon: your recently used and most used commands and suggestions for the next one.',
                      props.quickBandShown
                        ? 'Hurtigbåndet vises under båndet. Klik for at skjule det.'
                        : 'Vis hurtigbåndet under båndet: dine senest og mest brugte kommandoer og forslag til den næste.',
                      props.uiLang,
                    )}
                  />
                )}
                <div className="ribbon-col">
                  <ToolBtn cmd="ISOLATEOBJECTS" label="Isolate" icon="LAYER" />
                  <ToolBtn cmd="HIDEOBJECTS" label="Hide Obj" icon="ERASE" />
                  <ToolBtn cmd="UNISOLATEOBJECTS" label="Show All" icon="LAYER" />
                </div>
              </div>
              <div className="ribbon-group-title">
                {feat('compare_data_qa') ? trBi('Palettes, Trace & Visibility', 'Paletter, sporing og synlighed', props.uiLang) : trBi('Palettes & Visibility', 'Paletter og synlighed', props.uiLang)}
              </div>
            </div>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <RibbonHintButton
                  hintCmd="MEASUREGEOM"
                  hintLabel="Quick Meas"
                  suppressHintOnClick={props.quickMeasureActive}
                  aria-pressed={props.quickMeasureActive}
                  className={`cad-tool-btn large ${props.quickMeasureActive ? 'active' : ''}`}
                  onClick={props.onToggleQuickMeasure}
                >
                  <CadIcon name="DIST" size={18} />
                  <span>{tr("Quick Meas")}</span>
                </RibbonHintButton>
                <ToolBtn cmd="DIST" label="Distance" large />
                <ToolBtn cmd="AREA" label="Area" large />
                <ToolBtn cmd="CAL" label="QuickCalc" icon="DIST" large open={props.quickCalcOpen} suppressHintOnClick={props.quickCalcOpen} onClick={props.onToggleQuickCalc} />
                <div className="ribbon-col">
                  <ToolBtn cmd="ID" label="ID Point" icon="POINT" />
                  <ToolBtn cmd="LIST" label="List Info" icon="TEXT" />
                  {feat('sheets_publish_packaging') && (
                    <ToolBtn cmd="LAYERSTATE" label={tr("Layer States")} icon="LAYER" />
                  )}
                </div>
              </div>
              <div className="ribbon-group-title">{tr("Inquiry & Analysis")}</div>
            </div>
          </>
        )}

        {activeTab === 'tools' && (
          <>
            {((aiEnabled && COMPILE_ENABLE_MCP && props.onOpenAgentConnect) || feat('automation_scripting') || feat('compare_data_qa') || feat('nesting_2d') || feat('split_parts') || feat('ai_laser_studio')) && (
              <div className="ribbon-group">
                <div className="ribbon-group-body">
                  {aiEnabled && COMPILE_ENABLE_MCP && props.onOpenAgentConnect && (
                    <ToolBtn
                      cmd="AICONNECT"
                      label={tr("AI Agent")}
                      icon="PLUGCONNECT"
                      large
                      onClick={props.onOpenAgentConnect}
                      title="Connect a local AI agent — Claude, Codex, Antigravity, Cursor, T3 Code (AICONNECT / MCP)"
                    />
                  )}
                  {aiEnabled && feat('experimental_ai') && (
                    <ToolBtn
                      cmd="AICHAT"
                      label={COMPILE_ENABLE_AI ? tr("AI Chat") : "AI Chat"}
                      icon="TEXT"
                      large
                      suppressHintOnClick={props.showAiPanel}
                      onClick={props.onToggleAiPanel}
                      title="AI Chat (AICHAT)"
                    />
                  )}
                  {aiEnabled && COMPILE_ENABLE_MCP && feat('experimental_ai') && feat('automation_scripting') && (
                    <ToolBtn
                      cmd="AISCRIPT"
                      label={tr("AI Script")}
                      icon="SCRIPT"
                      large
                      title={tr("Describe a script in your own words: a local AI writes it in the Script Console, you check it and click Run (AISCRIPT)")}
                    />
                  )}
                  {feat('automation_scripting') && (
                    <>
                      <ToolBtn cmd="SCRIPT" label="Run Script" icon="SCRIPT" large title="Run a command script (.scr): command-line input, one command per line (SCRIPT)" />
                      <ToolBtn cmd="APPLOAD" label="LISP" icon="APPLOAD" large title="Load and run CAD LISP (.lsp) and create your own commands (APPLOAD)" />
                      <ToolBtn cmd="JSRUN" label="JS Macro" icon="JSRUN" large title="Run a JavaScript macro in an isolated sandbox (JSRUN)" />
                    </>
                  )}
                  {feat('compare_data_qa') && (
                    <>
                      <ToolBtn cmd="DWGCOMPARE" label="DWG Compare" icon="ZOOM" large onClick={() => props.onOpenDialog('compare')} />
                      <ToolBtn cmd="COUNT" label="Count" icon="ARRAY" large onClick={() => props.onOpenDialog('count')} />
                      <ToolBtn cmd="DATAEXTRACTION" label="Parts List (BOM)" icon="ARRAY" large onClick={() => props.onOpenDialog('extract')} title="Parts list / BOM with quantities and attribute columns — CSV or table (DATAEXTRACTION)" />
                    </>
                  )}
                  {feat('nesting_2d') && (
                    <ToolBtn cmd="NEST" label="2D Nesting" icon="NEST" large onClick={() => props.onOpenDialog('nesting')} title="2D True-Shape Sheet Nesting Studio (NEST)" />
                  )}
                  {feat('nesting_remnant') && (
                    <ToolBtn cmd="NESTREMNANT" label={tr("Nest on Remnant")} icon="NEST" large title={tr("Nest parts inside a leftover plate: pick its closed outline on the canvas (NESTREMNANT)")} />
                  )}
                  {feat('split_parts') && (
                    <ToolBtn
                      cmd="SPLITPARTS"
                      label={tr("Split Parts")}
                      icon="SPLITPARTS"
                      large
                      onClick={() => props.onOpenDialog('splitParts')}
                      title="Split multi-part drawing into individual CAD files with material/qty text cleanup & custom properties (SPLITPARTS)"
                    />
                  )}
                  {feat('ai_laser_studio') && (
                    <ToolBtn
                      cmd="AILASER"
                      label={tr("Laser Studio")}
                      large
                      onClick={() => props.onOpenDialog('aiToLaser')}
                      title={
                        tr("Laser Studio: prepare one or many DXF, DWG, Adobe Illustrator (.ai), SVG or PDF files as laser-ready CUT / SCORE / ENGRAVE files without losing detail (AILASER)")
                      }
                    />
                  )}
                  {feat('compare_data_qa') && (
                    <ToolBtn cmd="AUDIT" label="Audit & Fix" icon="UNITS" large />
                  )}
                </div>
                <div className="ribbon-group-title">{tr("Automation, Compare & Data")}</div>
              </div>
            )}
            {feat('compare_data_qa') && (
              <div className="ribbon-group">
                <div className={aiEnabled ? 'ribbon-col' : 'ribbon-group-body'}>
                  <ToolBtn cmd="PREEXPORTAUDIT" label="Pre-Export Check" icon="UNITS" title="Check the drawing before you send or export it — every finding can be selected and fixed (PREEXPORTAUDIT)" />
                  <ToolBtn cmd="SHAREVIEWER" label="Share for Review" icon="SAVE" title="Save an offline HTML page your client can draw and comment on in any browser (SHAREVIEWER)" />
                  <ToolBtn cmd="IMPORTREDLINES" label="Import Markups" icon="OPEN" title="Bring the client's saved comments back in as a review layer (IMPORTREDLINES)" />
                </div>
                <div className="ribbon-group-title">{tr("Review & Share")}</div>
              </div>
            )}
            {feat('automation_scripting') && (
              <div className="ribbon-group">
                <div className="ribbon-group-body">
                  <ToolBtn cmd="ALIASEDIT" label="Aliases" icon="UNITS" large desc="Give commands your own short names" onClick={() => props.onOpenDialog('aliases')} />
                </div>
                <div className="ribbon-group-title">{tr("Power Tools & Aliases")}</div>
              </div>
            )}
          </>
        )}

        {activeTab === 'poweredit' && feat('power_edit_tools') && (
          <PowerEditRibbonGroups
            Btn={ToolBtn}
            extra={feat('linked_iso_views') ? {
              'pe-draw': (
                <ToolBtn
                  cmd="ISOLINK"
                  label="Linked Iso View"
                  icon="ISOLINK"
                  describe="Make an iso view that stays linked to its originals: edit the originals and the view follows. Select the view to switch projection, add or remove originals, or break the link."
                />
              ),
            } : undefined}
          />
        )}
        {activeTab === 'poweredit' && !feat('power_edit_tools') && feat('linked_iso_views') && (
          <div className="ribbon-group" data-ribbon-group="pe-linked-views">
            <div className="ribbon-group-body">
              <div className="ribbon-col">
                <ToolBtn
                  cmd="ISOLINK"
                  label="Linked Iso View"
                  icon="ISOLINK"
                  describe="Make an iso view that stays linked to its originals: edit the originals and the view follows. Select the view to switch projection, add or remove originals, or break the link."
                />
              </div>
            </div>
            <div className="ribbon-group-title">{tr("Linked Views")}</div>
          </div>
        )}

        {activeTab === 'output' && (
          <>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <div className="ribbon-col">
                  <ToolBtn cmd="PLOT" label={tr("Plot PDF")} onClick={() => props.onOpenDialog('plot')} />
                  <ToolBtn
                    cmd="EXPORTALLPDF"
                    label={tr("All to PDF")}
                    icon="PLOT"
                    onClick={props.onOpenBatchPdf}
                    title={tr("Export all open drawings to a merged PDF or ZIP of PDFs (EXPORTALLPDF)")}
                  />
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="TILEDPLOT" label={tr("Tiled 1:1")} icon="GRID" />
                  <ToolBtn
                    cmd="BATCHEXPORT"
                    label={tr("Batch ZIP")}
                    icon="SAVE"
                    onClick={props.onOpenBatchExport}
                    title="Batch export all open drawings as DWG, DXF, F2D, SVG, or PDF (BATCHEXPORT)"
                  />
                </div>
              </div>
              <div className="ribbon-group-title">{tr("Plot & Print")}</div>
            </div>
            {feat('sheets_publish_packaging') && (
              <div className="ribbon-group" data-ribbon-group="sheets-publish">
                <div className="ribbon-group-body">
                  <ToolBtn cmd="LAYOUT" label={tr("Sheets")} icon="RECTANG" large />
                  <div className="ribbon-col">
                    <ToolBtn cmd="MVIEW" label={tr("+ Viewport")} icon="RECTANG" />
                    <ToolBtn cmd="PAGESETUP" label={tr("Page Setup")} icon="UNITS" />
                    <ToolBtn cmd="VPLAYER" label={tr("VP Layers")} icon="LAYER" />
                  </div>
                  <div className="ribbon-col">
                    <ToolBtn cmd="PUBLISH" label={tr("Publish PDF")} icon="PLOT" />
                    <ToolBtn cmd="SHEETSET" label={tr("Sheet Set")} icon="PLOT" />
                    <ToolBtn cmd="PLOTSTYLE" label={tr("Plot Styles")} icon="HATCH" />
                  </div>
                </div>
                <div className="ribbon-group-title">{tr("Sheets & Publish")}</div>
              </div>
            )}
            {feat('sheets_publish_packaging') && (
              <div className="ribbon-group" data-ribbon-group="package-exchange">
                <div className="ribbon-group-body">
                  <ToolBtn cmd="ETRANSMIT" label={tr("Send as ZIP")} icon="SAVE" large />
                  <div className="ribbon-col">
                    <ToolBtn cmd="TEMPLATE" label={tr("Template")} icon="SAVE" />
                    <ToolBtn cmd="SAVEGIT" label={tr("Git .f2d")} icon="SAVE" />
                    <ToolBtn cmd="DWGOUTMODERN" label="DWG + DXF" icon="SAVE" />
                  </div>
                </div>
                <div className="ribbon-group-title">{tr("Package & Exchange")}</div>
              </div>
            )}
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <div className="ribbon-col">
                  <ToolBtn cmd="DWGOUT" label={tr("Export DWG")} icon="SAVE" onClick={props.onExportDwg} />
                  <ToolBtn cmd="DXFOUT" label={tr("Export DXF")} icon="SAVE" onClick={props.onExportDxf} />
                  {/* Laser-Heal (Preview): Illustrator → Laser with its plan, in the only two-button Output column, so it sits on the
                      row of Laser Clean right beside it without widening Output (Suite 07 7.1 at 1280 px). Core unchanged. */}
                  {feat('laser_heal') && (
                    <ToolBtn
                      cmd="LASERHEAL"
                      label="Laser-Heal"
                      icon="TRIM"
                      onClick={() => props.onOpenDialog('aiToLaser')}
                      title={tr("Laser-Heal: kerf-based action plan in Laser Studio — finds dust, gaps, micro-holes, double cuts, sharp corners and loose islands, then applies the fixes in one Undo step (LASERHEAL)")}
                    />
                  )}
                </div>
                <div className="ribbon-col">
                  <ToolBtn cmd="SAVE" hintCmd={null} label={tr("Save .f2d")} icon="SAVE" onClick={props.onSaveF2d} title={tr("Save native Desk2D .f2d project")} />
                  <ToolBtn cmd="SVGOUT" label={tr("Export SVG")} icon="SAVE" onClick={props.onExportSvg} />
                  <ToolBtn cmd="PNG" hintCmd={null} label={tr("Export PNG")} icon="SAVE" onClick={props.onExportPng} />
                </div>
              </div>
              <div className="ribbon-group-title">{tr("CAD & Vector Export")}</div>
            </div>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <div className="ribbon-col">
                  {feat('split_parts') && (
                    <ToolBtn
                      cmd="SPLITPARTS"
                      label={tr("Split Parts")}
                      icon="SPLITPARTS"
                      onClick={() => props.onOpenDialog('splitParts')}
                      title={tr("Split multi-part drawing into individual CAD files with material/qty text cleanup & custom properties (SPLITPARTS)")}
                    />
                  )}
                  {feat('nesting_2d') && (
                    <ToolBtn cmd="NEST" label="2D Nesting" icon="NEST" onClick={() => props.onOpenDialog('nesting')} title={tr("2D True-Shape Sheet Nesting Studio (NEST)")} />
                  )}
                  {feat('dxf_laser_cleanup') && (
                    <ToolBtn cmd="LASERCLEAN" label={tr("Laser Clean")} icon="LASERCLEAN" title={tr("DXF Laser Cleanup — remove bend lines, title block, text, dimensions… from one drawing or a batch of files before laser cutting (LASERCLEAN)")} />
                  )}
                </div>
                {/* Laser file (DXF) is Core (nybegynder-emne-01): a new user finds the way to a laser file here. Box Maker
                    shares this column: a column of its own made Output too wide at 1280 px in German with other systems' fonts. */}
                <div className="ribbon-col">
                    <ToolBtn cmd="LASERFILE" hintCmd={null} label={tr("Laser file (DXF)")} icon="SAVE" onClick={props.onExportLaserDxf}
                      title={tr("Choose layers for the laser DXF. Select an outline first to save just that part.")} />
                    {feat('nesting_remnant') && (
                      <ToolBtn cmd="NESTREMNANT" label={tr("Nest on Remnant")} icon="NEST" title={tr("Nest parts inside a leftover plate: pick its closed outline on the canvas (NESTREMNANT)")} />
                    )}
                    {feat('laser_box_maker') && (
                      <ToolBtn cmd="FINGERBOX" label={tr("Box Maker")} icon="FINGERBOX" title={tr("Finger-joint box for laser / CNC — enter size, material and kerf, see the plates, then place them on the canvas (FINGERBOX)")} />
                    )}
                </div>
                {(feat('sheet_unfold') || feat('ai_laser_studio')) && (
                  <div className="ribbon-col">
                    {feat('sheet_unfold') && (
                      <ToolBtn cmd="UNFOLD" label={tr("Unfold sheet")} icon="NEST" title={tr("Unfold sheet") + ' (UNFOLD)'} />
                    )}
                    {feat('ai_laser_studio') && (
                      <ToolBtn
                        cmd="AILASER"
                        label={tr("Laser Studio")}
                        onClick={() => props.onOpenDialog('aiToLaser')}
                        title={tr("Laser Studio: prepare one or many DXF, DWG, Adobe Illustrator (.ai), SVG or PDF files as laser-ready CUT / SCORE / ENGRAVE files without losing detail (AILASER)")}
                      />
                    )}
                  </div>
                )}
                {feat('cam_nesting') && (
                  <div className="ribbon-col">
                    <ToolBtn cmd="GEOMDOCTOR" label={tr("Geometry Doctor")} title={tr("CNC step 1 — clean duplicates, close tiny gaps (preview before apply)")} />
                    <ToolBtn cmd="DOGBONE" label={tr("Dog-bones")} title={tr("CNC step 2 (router) — round corner reliefs so square parts fit")} />
                    <ToolBtn cmd="KERFCOMP" label={tr("Kerf Offset")} title={tr("CNC step 3 — offset outlines by half the kerf / bit diameter")} />
                  </div>
                )}
                {(feat('cam_nesting') || feat('dxf_engrave_filename')) && (
                  <div className="ribbon-col">
                    {feat('cam_nesting') && (
                      <>
                        <ToolBtn cmd="GCODEOUT" label={tr("CNC / CAM")} onClick={() => props.onOpenDialog('camStudio')} title={tr("CNC step 4 — CNC / CAM Studio: guided workflow, toolpath simulation & G-code export")} />
                        <ToolBtn cmd="CUTLIST" label={tr("Cut List")} title={tr("Panel cut list table (holes counted inside their panel)")} />
                      </>
                    )}
                    {feat('dxf_engrave_filename') && (
                      <ToolBtn cmd="ENGRAVETEXT" label={tr("Engrave Name")} title={tr("Engrave the file name (e.g. the part number) or free text inside the part on an engraving layer & pen — open drawing or a batch of DXF files (ENGRAVETEXT)")} />
                    )}
                  </div>
                )}
              </div>
              <div className="ribbon-group-title">
                {feat('cam_nesting') ? (tr("CNC, Laser & Nesting")) : (tr("Parts, Laser & Nesting"))}
              </div>
            </div>
            <div className="ribbon-group">
              <div className="ribbon-group-body">
                <div className="ribbon-col">
                  <ToolBtn cmd="PURGE" label={tr("Purge")} icon="ERASE" />
                  <ToolBtn cmd="OVERKILL" label={tr("Overkill")} icon="TRIM" />
                  <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }}>
                    <span style={{ color: 'var(--accent)', fontSize: 10, fontWeight: 500 }}>
                      {doc.settings.units}
                    </span>
                    <ToolBtn
                      cmd="UNITS"
                      icon={false}
                      label={tr("Units & Scale")}
                      ariaLabel={`${tr("Units & Scale")} ${doc.settings.units}`}
                      onClick={() => props.onOpenDialog('units', 'drawingUnits')}
                    />
                  </label>
                </div>
              </div>
              <div className="ribbon-group-title">{tr("Cleanup & Setup")}</div>
            </div>
          </>
        )}
      </div>
      {showArrows && scrollButton('right')}
        {activeTab === 'home' && (
          <button type="button" className="ribbon-welcome" data-testid="open-welcome"
            data-pending={!props.welcomeConfirmed} aria-haspopup="dialog" aria-controls="quick-setup"
            title={tr("Open welcome setup")} onClick={props.onOpenWelcome}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 10.5 12 3l9 7.5M5 9v11h14V9M10 20v-6h4v6"/>
            </svg>
            {tr("Welcome")}
          </button>
        )}
      </div>
      <FileMenuDropdown
        open={fileMenuOpen}
        anchorRect={fileMenuAnchor}
        onClose={() => setFileMenuOpen(false)}
        returnFocusRef={fileMenuBtnRef}
        uiLang={props.uiLang}
        activeSaveFormat={props.activeSaveFormat}
        tabCount={props.tabCount}
        dirtyTabCount={props.dirtyTabCount}
        closableSavedTabCount={props.closableSavedTabCount}
        hasAutosave={Boolean(props.hasAutosave)}
        onNewBlank={() => props.onNewBlank()}
        onNewFromTemplate={props.onNewFromTemplate}
        onOpenTemplateFile={props.onOpenTemplateFile}
        startTemplateId={props.startTemplateId}
        onOpenFiles={props.onOpenFile}
        onRestoreAutosave={props.onRestoreAutosave}
        onDrawingVersions={props.onDrawingVersions}
        onSave={props.onSaveProject}
        onOpenSaveAs={props.onOpenSaveAs}
        onSaveAll={props.onSaveAll}
        onSaveAllToFolder={props.onSaveAllToFolder}
        onSaveTemplate={props.onSaveTemplate}
        onOpenPlot={openPlot}
        onOpenBatchPdf={props.onOpenBatchPdf}
        onOpenBatchExport={props.onOpenBatchExport}
        onOpenSplitParts={feat('split_parts') ? () => props.onOpenDialog('splitParts') : undefined}
        onExportDwg={props.onExportDwg}
        onExportDxf={props.onExportDxf}
        onExportSvg={props.onExportSvg}
        onExportPng={props.onExportPng}
        onExportETransmit={() => {
          props.onToolButton?.('ETRANSMIT');
          props.onExportETransmit();
        }}
        onOpenAgentConnect={aiEnabled && COMPILE_ENABLE_MCP ? props.onOpenAgentConnect : undefined}
        onOpenRename={props.onOpenRenameDrawing}
        onDuplicateTab={props.onDuplicateTab}
        onCloseActiveTab={props.onCloseActiveTab}
        onCloseOtherTabs={props.onCloseOtherTabs}
        onCloseSavedTabs={props.onCloseSavedTabs}
        onCloseAllTabs={props.onCloseAllTabs}
        renderRecent={props.fileMenuRecent}
        renderMyTemplates={props.fileMenuMyTemplates}
      />
      {tabMenuOpen && tabMenuPos && props.onUpdateHiddenRibbonTabs && (
        <div
          ref={tabMenuRef}
          className="ribbon-tabs-customize-menu"
          data-testid="ribbon-tabs-customize-menu"
          role="dialog"
          aria-label={tUi('ribbon.customize.title', uiLang)}
          style={{ top: tabMenuPos.top, left: tabMenuPos.left }}
        >
          <div className="ribbon-customize-header">
            <span className="ribbon-customize-title">{tUi('ribbon.customize.title', uiLang)}</span>
            <span className="ribbon-customize-count">
              {visibleTabs.length}/{availableTabs.length}
            </span>
          </div>
          <p className="ribbon-customize-subtitle">{tUi('ribbon.customize.subtitle', uiLang)}</p>
          <div className="ribbon-customize-list">
            {availableTabs.map((t) => {
              const isVisible = visibleTabSet.has(t);
              const isLastVisible = isVisible && visibleTabs.length <= 1;
              return (
                <label
                  key={t}
                  className={`ribbon-customize-row ${isVisible ? 'is-on' : 'is-off'} ${isLastVisible ? 'is-locked' : ''}`}
                  title={isLastVisible ? tUi('ribbon.customize.lastTabHint', uiLang) : undefined}
                >
                  <input
                    type="checkbox"
                    data-testid={`ribbon-customize-toggle-${t}`}
                    checked={isVisible}
                    disabled={isLastVisible}
                    onChange={(e) => {
                      const next = setRibbonTabVisibility(
                        hiddenRibbonTabs,
                        t,
                        e.target.checked,
                        availableTabs,
                      );
                      props.onUpdateHiddenRibbonTabs?.(next);
                    }}
                  />
                  <span className="ribbon-customize-text">
                    <span className="ribbon-customize-name">{getRibbonTabLabel(t, uiLang)}</span>
                    <span className="ribbon-customize-desc">{getRibbonTabSummary(t, uiLang)}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <div className="ribbon-customize-footer">
            <button
              type="button"
              className="mini-btn"
              data-testid="ribbon-customize-show-all"
              disabled={hiddenAvailableCount === 0}
              onClick={() => props.onUpdateHiddenRibbonTabs?.([])}
            >
              {tUi('ribbon.customize.showAll', uiLang)}
            </button>
          </div>
        </div>
      )}
    </header>
    </RibbonToolContext.Provider>
  );
});
