import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Point2D, RAD2DEG } from '@geom/index';
import {
  APP_LANGUAGES,
  AppLanguage,
  CadDocument,
  DrawingSettings,
  getActiveAnnotationScale,
  isCommandVisibleInUi,
  isFeatureEnabled,
  OsnapModes,
  trFmt,
  trUi,
  tUi,
  worldToUcs,
} from '@core/index';
import { getCachedParametricDof, paramMsg } from '@parametric/index';
import { SheetActions } from './SheetActions';
import { VisibilityStatus } from './VisibilityStatus';
import { spaceEntities } from '@core/spaceEntities';
import { formatDrawingScale } from '@core/drawingScale';
import {
  decideStatusBarKeyDown,
  decideStatusBarOutsidePointer,
  type StatusBarMenuId,
} from './statusBarMenus';

interface StatusBarProps {
  doc: CadDocument;
  cursorWorld?: Point2D;
  subscribeCursorWorld?: (listener: (pt: Point2D) => void) => () => void;
  selectedCount: number;
  activeZoom?: number;
  uiLang?: AppLanguage;
  onToggleLanguage?: () => void;
  onSelectLanguage?: (lang: AppLanguage) => void;
  onUpdateSettings: (patch: Partial<DrawingSettings>) => void;
  onUpdateOsnap: (patch: Partial<OsnapModes>) => void;
  onShowAllLayers?: () => void;
  onRunCommand?: (cmd: string) => void;
  onSwitchSpace: (space: 'model' | string) => void;
  onAddSheet: () => void;
  onSheetAction: (id: string, to?: number) => void;
  onOpenUnits: () => void;
  onResetUcs: () => void;
  onZoomExtents: () => void;
  /** Show toggles for Preview feature groups (CONSTR, ISO). Defaults to true. */
  showPreviewFeatures?: boolean;
  /** Monotonic counter incremented when a command starts so open StatusBar menus close immediately. */
  commandStartSeq?: number;
}

const ZERO_PT: Point2D = { x: 0, y: 0 };

export const StatusBar: React.FC<StatusBarProps> = React.memo(({
  doc,
  cursorWorld,
  subscribeCursorWorld,
  selectedCount,
  activeZoom,
  uiLang = 'en',
  onToggleLanguage,
  onSelectLanguage,
  onUpdateSettings,
  onUpdateOsnap,
  onRunCommand,
  onShowAllLayers,
  onSwitchSpace,
  onAddSheet,
  onSheetAction,
  onOpenUnits,
  onResetUcs,
  onZoomExtents,
  showPreviewFeatures = true,
  commandStartSeq = 0,
}) => {
  const [showOsnapMenu, setShowOsnapMenu] = useState(false);
  const [showPolarMenu, setShowPolarMenu] = useState(false);
  const [showConstrMenu, setShowConstrMenu] = useState(false);
  const [showLangMenu, setShowLangMenu] = useState(false);
  const langWrapRef = useRef<HTMLDivElement | null>(null);
  const langBtnRef = useRef<HTMLButtonElement | null>(null);
  const osnapWrapRef = useRef<HTMLDivElement | null>(null);
  const osnapBtnRef = useRef<HTMLButtonElement | null>(null);
  const polarWrapRef = useRef<HTMLDivElement | null>(null);
  const polarBtnRef = useRef<HTMLButtonElement | null>(null);
  const constrWrapRef = useRef<HTMLDivElement | null>(null);
  const constrBtnRef = useRef<HTMLButtonElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const [tabsOverflow, setTabsOverflow] = useState(false);
  const [menu, setMenu] = useState<{ id: string; tab: HTMLElement } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuIndex = menu ? doc.layouts.findIndex(l => l.id === menu.id) : -1;
  const dragId = useRef<string | null>(null);
  const [gap, setGap] = useState<number | null>(null);

  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector('button')?.focus();
    const dismiss = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', dismiss, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', dismiss, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  const finishMenu = (to?: number) => {
    if (!menu) return;
    setMenu(null);
    onSheetAction(menu.id, to);
    requestAnimationFrame(() => {
      const tab = to === undefined ? tabsRef.current?.querySelector<HTMLElement>('.space-tab.active') : menu.tab;
      tab?.focus();
    });
  };

  const insertionGap = (strip: HTMLElement, x: number) => {
    const tabs = strip.children;
    for (let i = 1; i < tabs.length; i++) {
      const box = tabs[i].getBoundingClientRect();
      if (x < box.left + box.width / 2) return i - 1;
    }
    return doc.layouts.length;
  };

  const tr = (text: string, ctx?: string) => trUi(text, uiLang, ctx);
  const s = doc.settings;
  const activeScale = getActiveAnnotationScale(doc);

  // Only when the layout tab strip scrolls (more layouts than fit): show the tab in full, beside the pinned
  // Model tab and with room for its focus ring. Browsers leave an already partly visible tab cut off on focus.
  const revealTab = (tab: HTMLElement | null | undefined) => {
    const strip = tabsRef.current;
    const model = strip?.firstElementChild;
    if (!strip || !tab || strip.scrollWidth <= strip.clientWidth) return;
    if (tab === model) {
      strip.scrollLeft = 0;
      return;
    }
    // Model is pinned inside the scroll area. The picker and Add sheet sit outside it.
    const box = strip.getBoundingClientRect();
    const left = (model?.getBoundingClientRect().right ?? box.left) + 3;
    const right = box.right - 3;
    const r = tab.getBoundingClientRect();
    if (r.left < left) strip.scrollLeft -= left - r.left;
    else if (r.right > right) strip.scrollLeft += r.right - right;
  };
  // The focused tab while the keyboard is in the strip, otherwise the active one.
  const keepTabInView = () => {
    const strip = tabsRef.current;
    const focused = document.activeElement;
    revealTab(strip?.contains(focused) && focused instanceof HTMLElement
      ? focused
      : strip?.querySelector<HTMLElement>('.space-tab.active'));
  };
  useLayoutEffect(() => {
    const strip = tabsRef.current;
    const model = strip?.firstElementChild;
    if (!strip || !model) return;
    const fit = () => {
      // Cap long labels at the space available beside the translated Model tab.
      strip.style.setProperty('--sheet-pinned-width', Math.ceil(model.getBoundingClientRect().width) + 'px');
      // Include the picker's footprint so it disappears when the tabs fit without it.
      const picker = strip.parentElement?.querySelector<HTMLElement>('.space-picker');
      setTabsOverflow(strip.scrollWidth > strip.clientWidth + (picker ? picker.offsetWidth + 3 : 0));
      keepTabInView();
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(strip);
    observer.observe(model);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.activeSpace, doc.layouts, uiLang]);

  const closeAllMenus = () => {
    setShowPolarMenu(false);
    setShowOsnapMenu(false);
    setShowConstrMenu(false);
    setShowLangMenu(false);
  };

  useEffect(() => {
    if (!commandStartSeq) return;
    closeAllMenus();
  }, [commandStartSeq]);

  useLayoutEffect(() => {
    const active: { id: StatusBarMenuId; wrap: React.RefObject<HTMLDivElement | null>; btn: React.RefObject<HTMLButtonElement | null> } | null = showLangMenu
      ? { id: 'lang', wrap: langWrapRef, btn: langBtnRef }
      : showOsnapMenu
        ? { id: 'osnap', wrap: osnapWrapRef, btn: osnapBtnRef }
        : showPolarMenu
          ? { id: 'polar', wrap: polarWrapRef, btn: polarBtnRef }
          : showConstrMenu
            ? { id: 'constr', wrap: constrWrapRef, btn: constrBtnRef }
            : null;
    if (!active) return;

    const getItems = () =>
      Array.from(
        active.wrap.current?.querySelectorAll<HTMLElement>('.st-popover button:not(:disabled), .st-popover input:not(:disabled)') ?? [],
      );
    // Focus on mount. A later animation frame could steal focus back from the command line.
    const pop = active.wrap.current?.querySelector<HTMLElement>('.st-popover');
    const preferred =
      pop?.querySelector<HTMLElement>('[aria-checked="true"], .st-pop-opt.active') ?? getItems()[0];
    preferred?.focus({ preventScroll: true });

    const suppressStrayViewportMouseDown = () => {
      const stopMouseDown = (ev: MouseEvent) => {
        if (ev.target instanceof Element && ev.target.closest('.cad-viewport')) {
          ev.preventDefault();
          ev.stopPropagation();
        }
        cleanup();
      };
      const cleanup = () => {
        window.removeEventListener('mousedown', stopMouseDown, true);
        window.removeEventListener('pointerup', cleanup, true);
        window.removeEventListener('mouseup', cleanup, true);
      };
      window.addEventListener('mousedown', stopMouseDown, true);
      window.addEventListener('pointerup', cleanup, true);
      window.addEventListener('mouseup', cleanup, true);
      requestAnimationFrame(cleanup);
    };

    const handleOutside = (event: PointerEvent | MouseEvent) => {
      const insideWrap = Boolean(active.wrap.current?.contains(event.target as Node));
      const insideViewport = event.target instanceof Element && Boolean(event.target.closest('.cad-viewport'));
      const decision = decideStatusBarOutsidePointer(active.id, insideWrap, insideViewport);
      if (!decision.close) return;
      if (decision.suppressViewportClick) {
        event.preventDefault();
        event.stopPropagation();
        if (event.type === 'pointerdown') suppressStrayViewportMouseDown();
      }
      closeAllMenus();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const decision = decideStatusBarKeyDown(active.id, event.key);
      if (decision.close) {
        if (decision.consumeEscape) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        closeAllMenus();
        requestAnimationFrame(() => active.btn.current?.focus({ preventScroll: true }));
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        const items = getItems();
        if (items.length === 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const cur = items.indexOf(document.activeElement as HTMLElement);
        let nextIdx = 0;
        if (event.key === 'ArrowDown') nextIdx = cur >= 0 ? (cur + 1) % items.length : 0;
        else if (event.key === 'ArrowUp') nextIdx = cur >= 0 ? (cur - 1 + items.length) % items.length : items.length - 1;
        else if (event.key === 'End') nextIdx = items.length - 1;
        items[nextIdx]?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('pointerdown', handleOutside, true);
    window.addEventListener('mousedown', handleOutside, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handleOutside, true);
      window.removeEventListener('mousedown', handleOutside, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [showLangMenu, showOsnapMenu, showPolarMenu, showConstrMenu]);

  // Preview toggles stay visible if the drawing already uses them, so state is never stranded.
  const showConstrToggle =
    isFeatureEnabled('parametric_constraints', showPreviewFeatures) ||
    Boolean(s.inferConstraints) ||
    (doc.constraints?.length ?? 0) > 0;
  const showIsoToggle = isCommandVisibleInUi('ISOPLANE', showPreviewFeatures) || Boolean(s.isometricSnap);
  const constraintCount = doc.constraints?.length ?? 0;
  const dofInfo = useMemo(
    () =>
      constraintCount > 0 && (showConstrMenu || s.inferConstraints || s.showConstraints !== false)
        ? getCachedParametricDof(doc)
        : null,
    // Keyed on geometry/layers/constraints/parameters — never on `doc.camera` so pan/zoom stays zero-cost!
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc.entities, doc.layers, doc.constraints, doc.parameters, constraintCount, showConstrMenu, s.inferConstraints, s.showConstraints],
  );
  const dofDotColor =
    !dofInfo
      ? null
      : dofInfo.overConstrainedIds.length > 0 || dofInfo.conflictingConstraintIds.length > 0
        ? '#f87171'
        : dofInfo.underConstrainedIds.length === 0 && dofInfo.fullyConstrainedIds.length > 0
          ? '#4ade80'
          : '#38bdf8';
  // On a layout sheet the cursor is in paper millimetres from the sheet's lower-left corner (the UCS is the model's).
  const onSheet = doc.activeSpace !== 'model';
  const ucsCustom =
    !onSheet && (Math.abs(doc.ucs.origin.x) > 1e-6 ||
    Math.abs(doc.ucs.origin.y) > 1e-6 ||
    Math.abs(doc.ucs.rotation) > 1e-6);
  const safePrec = Number.isFinite(s.precision) ? Math.max(0, Math.min(10, Math.round(s.precision))) : 2;
  const xSpanRef = useRef<HTMLSpanElement | null>(null);
  const ySpanRef = useRef<HTMLSpanElement | null>(null);
  const lastWorldRef = useRef<Point2D>(cursorWorld ?? ZERO_PT);
  if (cursorWorld) lastWorldRef.current = cursorWorld;

  // Imperatively update X/Y spans directly so moving the cursor triggers ZERO React re-renders!
  useEffect(() => {
    const updateDom = (pt: Point2D) => {
      lastWorldRef.current = pt;
      const disp = ucsCustom ? worldToUcs(pt, doc.ucs) : pt;
      if (xSpanRef.current) xSpanRef.current.textContent = `${ucsCustom ? 'uX:' : 'X:'} ${disp.x.toFixed(safePrec)}`;
      if (ySpanRef.current) ySpanRef.current.textContent = `${ucsCustom ? 'uY:' : 'Y:'} ${disp.y.toFixed(safePrec)}${onSheet ? ' mm' : ''}`;
    };
    updateDom(lastWorldRef.current);
    if (!subscribeCursorWorld) return undefined;
    return subscribeCursorWorld(updateDom);
  }, [subscribeCursorWorld, ucsCustom, doc.ucs, safePrec, onSheet]);

  const initialDisp = ucsCustom ? worldToUcs(lastWorldRef.current, doc.ucs) : lastWorldRef.current;

  const osnapItems: Array<{ key: keyof OsnapModes; label: string }> = [
    { key: 'endpoint', label: tr('Endpoint (END)') },
    { key: 'midpoint', label: tr('Midpoint (MID)') },
    { key: 'center', label: tr('Center (CEN)') },
    { key: 'geometricCenter', label: tr('Geometric Center') },
    { key: 'quadrant', label: tr('Quadrant (QUA)') },
    { key: 'intersection', label: tr('Intersection (INT)') },
    { key: 'perpendicular', label: tr('Perpendicular (PER)') },
    { key: 'tangent', label: tr('Tangent (TAN)') },
    { key: 'extension', label: tr('Extension (EXT)') },
    { key: 'parallel', label: tr('Parallel (PAR)') },
    { key: 'insertion', label: tr('Insertion (INS)') },
    { key: 'node', label: tr('Node (NOD)') },
    { key: 'nearest', label: tr('Nearest (NEA)') },
  ];

  const footer = (
    <footer
      className="cad-statusbar"
      data-testid="statusbar"
      onFocus={(e) => {
        if (e.target instanceof HTMLElement && !tabsRef.current?.contains(e.target) && !e.target.closest('.st-popover')) {
          e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }}
    >
      {/* Live World / UCS Coordinates */}
      <div
        className="status-coords"
        title={
          onSheet
            ? tr('Sheet coordinates in mm (from the lower-left corner of the paper)')
            : ucsCustom
            ? trFmt('UCS Coordinates ({deg}°)', { deg: (doc.ucs.rotation * RAD2DEG).toFixed(1) }, uiLang)
            : tr('World Coordinates (X, Y)')
        }
      >
        {/* One text node each: the cursor writes textContent directly, so React must never add or remove a node here. */}
        <span ref={xSpanRef}>{`${ucsCustom ? 'uX:' : 'X:'} ${initialDisp.x.toFixed(safePrec)}`}</span>
        <span ref={ySpanRef}>{`${ucsCustom ? 'uY:' : 'Y:'} ${initialDisp.y.toFixed(safePrec)}${onSheet ? ' mm' : ''}`}</span>
        <span className="status-sel-badge" data-testid="status-sel-badge">
          {selectedCount > 0
            ? trFmt('{count} sel', { count: selectedCount }, uiLang)
            : trFmt('{count} obj', { count: spaceEntities(doc).length }, uiLang)}
        </span>
      </div>

      {/* Model / Paper Space Layout Tabs */}
      <div className="space-navigation">
      <div
        className="space-tabs"
        role="tablist"
        aria-label={tr('Model and layouts')}
        ref={tabsRef}
        onDragOver={e => {
          if (!dragId.current) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          const strip = e.currentTarget;
          const right = strip.getBoundingClientRect().right;
          const left = strip.firstElementChild!.getBoundingClientRect().right;
          if (e.clientX > right - 14) strip.scrollLeft += 12;
          else if (e.clientX < left + 14) strip.scrollLeft -= 12;
          setGap(insertionGap(strip, e.clientX));
        }}
        onDragLeave={e => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setGap(null);
        }}
        onDrop={e => {
          const id = dragId.current;
          if (!id) return;
          e.preventDefault();
          e.stopPropagation();
          dragId.current = null;
          setGap(null);
          const from = doc.layouts.findIndex(l => l.id === id);
          const slot = insertionGap(e.currentTarget, e.clientX);
          const to = slot > from ? slot - 1 : slot;
          if (from >= 0 && from !== to) onSheetAction(id, to);
        }}
        onWheel={(e) => {
          // When more layouts exist than fit (compact widths), the strip scrolls sideways with the mouse wheel.
          const el = e.currentTarget;
          if (el.scrollWidth <= el.clientWidth || e.deltaX !== 0) return;
          el.scrollLeft += e.deltaY;
        }}
        onFocus={(e) => revealTab(e.target)}
        onBlur={(e) => {
          // Keyboard focus left the strip: bring the active tab back into view.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            revealTab(e.currentTarget.querySelector<HTMLElement>('.space-tab.active'));
          }
        }}
        onKeyDown={(e) => {
          // Left/Right/Home/End move between the layout tabs.
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
          const list = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('.space-tab'));
          if (list.length === 0) return;
          const cur = list.indexOf(e.target as HTMLElement);
          let next: HTMLElement | undefined;
          if (e.key === 'Home') next = list[0];
          else if (e.key === 'End') next = list[list.length - 1];
          else next = list[cur + (e.key === 'ArrowLeft' ? -1 : 1)];
          if (!next) return;
          e.preventDefault();
          next.focus();
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={doc.activeSpace === 'model'}
          data-testid="space-tab-model"
          className={`space-tab ${doc.activeSpace === 'model' ? 'active' : ''}`}
          onClick={() => onSwitchSpace('model')}
        >
          {tUi('status.model', uiLang)}
        </button>
        {doc.layouts.map((l, i) => (
          <button
            key={l.id}
            type="button"
            role="tab"
            aria-selected={doc.activeSpace === l.id}
            data-testid={`space-tab-${l.name}`}
            className={`space-tab ${doc.activeSpace === l.id ? 'active' : ''}`}
            draggable={doc.layouts.length > 1}
            data-insert={gap === i ? 'before' : gap === doc.layouts.length && i === gap - 1 ? 'after' : undefined}
            aria-haspopup="menu"
            aria-expanded={menu?.id === l.id}
            title={l.name + '\n' + tr('Drag to reorder or right-click for sheet options')}
            onDragStart={e => {
              dragId.current = l.id;
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('application/x-desk2d-sheet', l.id);
            }}
            onDragEnd={() => { dragId.current = null; setGap(null); }}
            onContextMenu={e => {
              e.preventDefault();
              setMenu({ id: l.id, tab: e.currentTarget });
            }}
            onKeyDown={e => {
              if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                e.preventDefault();
                e.stopPropagation();
                setMenu({ id: l.id, tab: e.currentTarget });
              } else if (e.ctrlKey && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                e.preventDefault();
                e.stopPropagation();
                const to = i + (e.key === 'ArrowLeft' ? -1 : 1);
                if (to >= 0 && to < doc.layouts.length) onSheetAction(l.id, to);
              }
            }}
            onClick={() => onSwitchSpace(l.id)}
            onDoubleClick={() => { if (doc.activeSpace === l.id) onRunCommand?.('LAYOUT'); }}
          >
            <span>{l.name}</span>
          </button>
        ))}
      </div>
        {tabsOverflow && (
          <label className="space-picker" title={tr('Sheets')}>
            <span aria-hidden="true">▾</span>
            <select aria-label={tr('Sheets')} value={doc.activeSpace} onChange={e => onSwitchSpace(e.target.value)}>
              <option value="model">{tUi('status.model', uiLang)}</option>
              {doc.layouts.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
        )}
        <button type="button" className="space-add" data-testid="sheet-add" onClick={e => {
          e.currentTarget.blur();
          onAddSheet();
        }} aria-label={tr('+ Add sheet')} title={tr('+ Add sheet')}>+</button>
      </div>

      {menu && menuIndex >= 0 && (
        <div ref={menuRef} role="menu" aria-label={doc.layouts[menuIndex].name}
          className="cad-context-menu sheet-tab-menu"
          style={{ left: Math.max(4, Math.min(menu.tab.getBoundingClientRect().left, window.innerWidth - 224)),
            bottom: window.innerHeight - menu.tab.getBoundingClientRect().top + 4 }}
          onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMenu(null); }}
          onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              e.preventDefault();
              setMenu(null);
              menu.tab.focus();
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const items = Array.from(e.currentTarget.querySelectorAll('button:enabled')) as HTMLButtonElement[];
              const i = items.indexOf(e.target as HTMLButtonElement);
              items[(i + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length]?.focus();
            }
          }}>
          <SheetActions menu lang={uiLang} index={menuIndex} count={doc.layouts.length}
            onCopy={() => finishMenu()} onMove={finishMenu} />
        </div>
      )}

      {/* AutoCAD Drafting Aid Toggles */}
      <div className="status-toggles">
        <button
          type="button"
          className={`st-btn ${s.gridVisible ? 'on' : ''}`}
          aria-pressed={Boolean(s.gridVisible)}
          data-help-cmd="GRID" onClick={() => onUpdateSettings({ gridVisible: !s.gridVisible })}
          title={tr('Grid — show or hide the drawing grid (F7)')}
        >
          {tUi('status.grid', uiLang)}
        </button>
        <button
          type="button"
          className={`st-btn ${s.snapEnabled ? 'on' : ''}`}
          aria-pressed={Boolean(s.snapEnabled)}
          data-help-cmd="SNAP" onClick={() => onUpdateSettings({ snapEnabled: !s.snapEnabled })}
          title={tr('Grid Snap — snap the cursor to grid points (F9)')}
        >
          {tUi('status.snap', uiLang)}
        </button>
        <button
          type="button"
          className={`st-btn ${s.ortho ? 'on' : ''}`}
          aria-pressed={Boolean(s.ortho)}
          data-help-cmd="ORTHO" onClick={() => onUpdateSettings({ ortho: !s.ortho, polar: s.ortho ? s.polar : false })}
          title={tr('Ortho — lock lines to 0° and 90° horizontal/vertical directions (F8)')}
        >
          {tUi('status.ortho', uiLang)}
        </button>

        {/* Polar Tracking with angle popover */}
        <div className="st-pop-wrap" ref={polarWrapRef}>
          <button
            type="button"
            className={`st-btn ${s.polar ? 'on' : ''}`}
            aria-pressed={Boolean(s.polar)}
            data-help-cmd="POLAR" onClick={() => onUpdateSettings({ polar: !s.polar, ortho: s.polar ? s.ortho : false })}
            title={tr('Polar Tracking — snap the cursor along angle guides (F10)')}
          >
            {tUi('status.polar', uiLang)} {s.polarAngleDeg}°
          </button>
          <button
            ref={polarBtnRef}
            type="button"
            className="st-caret"
            onClick={() => {
              setShowPolarMenu((v) => !v);
              setShowOsnapMenu(false);
              setShowConstrMenu(false);
              setShowLangMenu(false);
            }}
            title={tr('Polar Angle Increment')}
            aria-label={tr('Polar Angle Increment')}
            aria-expanded={showPolarMenu}
          >
            ▾
          </button>
          {showPolarMenu && (
            <div className="st-popover" role="menu" aria-label={tr('Polar Tracking Angle')}>
              <div className="st-pop-title">{tr('Polar Tracking Angle')}</div>
              {[15, 30, 45, 90].map((deg) => (
                <button
                  key={deg}
                  type="button"
                  role="menuitemradio"
                  aria-checked={s.polarAngleDeg === deg}
                  className={`st-pop-opt ${s.polarAngleDeg === deg ? 'active' : ''}`}
                  onClick={(e) => {
                    onUpdateSettings({ polarAngleDeg: deg, polar: true, ortho: false });
                    setShowPolarMenu(false);
                    if (e.detail === 0) requestAnimationFrame(() => polarBtnRef.current?.focus({ preventScroll: true }));
                  }}
                >
                  {trFmt('{deg}° increments ({a}, {b}, {c}...)', { deg, a: deg, b: deg * 2, c: deg * 3 }, uiLang)}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* OSNAP with snap mode checklist */}
        <div className="st-pop-wrap" ref={osnapWrapRef}>
          <button
            type="button"
            className={`st-btn ${s.osnapEnabled ? 'on' : ''}`}
            aria-pressed={Boolean(s.osnapEnabled)}
            data-help-cmd="OSNAP" onClick={() => onUpdateSettings({ osnapEnabled: !s.osnapEnabled })}
            title={tr('Object Snap — snap to endpoints, midpoints, centers and intersections (F3)')}
          >
            {tUi('status.osnap', uiLang)}
          </button>
          <button
            ref={osnapBtnRef}
            type="button"
            className="st-caret"
            onClick={() => {
              setShowOsnapMenu((v) => !v);
              setShowPolarMenu(false);
              setShowConstrMenu(false);
              setShowLangMenu(false);
            }}
            title={tr('Configure Object Snap Modes')}
            aria-label={tr('Configure Object Snap Modes')}
            aria-expanded={showOsnapMenu}
          >
            ▾
          </button>
          {showOsnapMenu && (
            <div className="st-popover osnap-pop" role="dialog" aria-label={tr('Object Snap Modes (F3)')}>
              <div className="st-pop-title">{tr('Object Snap Modes (F3)')}</div>
              {osnapItems.map((it) => (
                <label key={it.key} className="st-check-row">
                  <input
                    type="checkbox"
                    checked={s.osnapModes[it.key]}
                    onChange={(e) => onUpdateOsnap({ [it.key]: e.target.checked })}
                  />
                  <span>{it.label}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          className={`st-btn ${s.otrack ? 'on' : ''}`}
          aria-pressed={Boolean(s.otrack)}
          data-help-cmd="OTRACK" onClick={() => onUpdateSettings({ otrack: !s.otrack })}
          title={tr('Object Snap Tracking — show alignment guides from hovered snap points (F11)')}
        >
          {tUi('status.otrack', uiLang)}
        </button>
        <button
          type="button"
          className={`st-btn ${s.dynInput ? 'on' : ''}`}
          aria-pressed={Boolean(s.dynInput)}
          data-help-cmd="DYNMODE" onClick={() => onUpdateSettings({ dynInput: !s.dynInput })}
          title={tr('Dynamic Input — show distance and angle fields at the cursor (F12)')}
        >
          {tUi('status.dyn', uiLang)}
        </button>

        {/* Dynamic Live Constraints (CONSTR / F6) with Popover — Preview group only */}
        {showConstrToggle && (
        <div className="st-pop-wrap" ref={constrWrapRef}>
          <button
            type="button"
            data-help-cmd="CONSTRAINTINFER" data-testid="status-constr-toggle"
            className={`st-btn ${s.inferConstraints ? 'on' : ''}`}
            aria-pressed={Boolean(s.inferConstraints)}
            onClick={() => {
              if (onRunCommand) {
                onRunCommand('CONSTRAINTINFER');
              } else {
                const next = !s.inferConstraints;
                onUpdateSettings({
                  inferConstraints: next,
                  ...(next
                    ? {
                        showConstraints: true,
                        autoDimConstraints: s.autoDimConstraints ?? true,
                      }
                    : {}),
                });
              }
            }}
            title={tr('Dynamic Live Constraints while Drawing (F6 · Hold Ctrl to temporarily skip)')}
          >
            {dofDotColor && (
              <span
                style={{
                  display: 'inline-block',
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: dofDotColor,
                  marginRight: 4,
                  verticalAlign: 'middle',
                }}
              />
            )}
            CONSTR{constraintCount > 0 ? ` (${constraintCount})` : ''}
          </button>
          <button
            ref={constrBtnRef}
            type="button"
            data-testid="status-constr-menu-btn"
            className="st-caret"
            onClick={() => {
              setShowConstrMenu((v) => !v);
              setShowOsnapMenu(false);
              setShowPolarMenu(false);
              setShowLangMenu(false);
            }}
            title={tr('Configure Dynamic Constraints & DOF Status')}
            aria-label={tr('Configure Dynamic Constraints & DOF Status')}
            aria-expanded={showConstrMenu}
          >
            ▾
          </button>
          {showConstrMenu && (
            <div className="st-popover constr-pop" role="dialog" aria-label={tr('Dynamic Constraints (F6)')} data-testid="status-constr-popover">
              <div className="st-pop-title">{tr('Dynamic Constraints (F6)')}</div>
              <label className="st-check-row">
                <input
                  type="checkbox"
                  checked={Boolean(s.inferConstraints)}
                  onChange={(e) => {
                    if (onRunCommand) {
                      onRunCommand('CONSTRAINTINFER');
                    } else {
                      onUpdateSettings({
                        inferConstraints: e.target.checked,
                        ...(e.target.checked ? { showConstraints: true, autoDimConstraints: s.autoDimConstraints ?? true } : {}),
                      });
                    }
                  }}
                />
                <span>{tr('Live Infer while drawing')}</span>
              </label>
              <label className="st-check-row">
                <input
                  type="checkbox"
                  checked={s.autoDimConstraints !== false}
                  onChange={(e) => onUpdateSettings({ autoDimConstraints: e.target.checked })}
                />
                <span>{tr('Auto-Dim on typed input')}</span>
              </label>
              <label className="st-check-row">
                <input
                  type="checkbox"
                  checked={s.showConstraints !== false}
                  onChange={(e) => onUpdateSettings({ showConstraints: e.target.checked })}
                />
                <span>{tr('Show Badges & DOF Colors')}</span>
              </label>
              <div className="st-pop-dof">
                {dofInfo
                  ? paramMsg('dofSummary', { full: dofInfo.fullyConstrainedIds.length, under: dofInfo.underConstrainedIds.length, over: dofInfo.overConstrainedIds.length }, uiLang)
                  : tr('No constraints yet. Turn Live Infer ON and draw!')}
              </div>
              {onRunCommand && (
                <div className="st-pop-actions">
                  <button
                    type="button"
                    className="st-pop-opt"
                    onClick={() => {
                      onRunCommand('PARAMETERS');
                      setShowConstrMenu(false);
                    }}
                  >
                    {tr('Parameters & constraints…')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        )}
        <button
          type="button"
          className={`st-btn ${s.showLineweights ? 'on' : ''}`}
          aria-pressed={Boolean(s.showLineweights)}
          data-help-cmd="LWT" onClick={() => onUpdateSettings({ showLineweights: !s.showLineweights })}
          title={tr('Lineweight — show or hide line thickness on screen (LWT)')}
        >
          {tUi('status.lwt', uiLang)}
        </button>
        {showIsoToggle && (
        <button
          type="button"
          className={`st-btn ${s.isometricSnap ? 'on' : ''}`}
          aria-pressed={Boolean(s.isometricSnap)}
          onClick={() => {
            if (onRunCommand) {
              onRunCommand('ISOPLANE');
            } else {
              const order: Array<'top' | 'right' | 'left'> = ['top', 'right', 'left'];
              const cur = s.isoplane ?? 'top';
              const next = s.isometricSnap ? order[(order.indexOf(cur) + 1) % 3] : 'top';
              onUpdateSettings({ isometricSnap: !(s.isometricSnap && cur === 'left'), isoplane: next });
            }
          }}
          data-help-cmd="ISOPLANE" title={tr('Isometric Snap — draw on Top, Right or Left 30°/90°/150° planes (F5)')}
        >
          {s.isometricSnap ? `ISO:${(s.isoplane ?? 'top')[0].toUpperCase()}` : 'ISO'}
        </button>
        )}
        <button
          type="button"
          data-testid="status-scale-btn"
          className={`st-btn ${activeScale !== 1 ? 'on' : ''}`}
          onClick={() => {
            if (onRunCommand) {
              onRunCommand('CANNOSCALE');
            } else {
              const scales = [1, 10, 20, 50, 100];
              onUpdateSettings({ annotativeScale: scales[(scales.indexOf(activeScale) + 1) % scales.length] });
            }
          }}
          data-help-cmd="CANNOSCALE" title={tr('Annotative Scale — scale for text, dimensions and hatches; click to cycle (CANNOSCALE)')}
        >
          {formatDrawingScale(activeScale)}
        </button>
        <button
          type="button"
          className={`st-btn ${ucsCustom ? 'on' : ''}`}
          data-help-cmd="UCS" onClick={onResetUcs}
          title={
            ucsCustom
              ? tr('Custom UCS active — click to reset to World (WCS)')
              : tr('World Coordinate System (type UCS to move/rotate)')
          }
        >
          {ucsCustom ? `UCS ${(doc.ucs.rotation * RAD2DEG).toFixed(0)}°` : 'WCS'}
        </button>
        <button type="button" className="st-btn" data-help-cmd="UNITS" onClick={onOpenUnits} title={tr('Drawing Units & DimStyle (UN)')}>
          {s.units.toUpperCase()}
        </button>
        {(onSelectLanguage || onToggleLanguage) && (
          <div className="st-pop-wrap" ref={langWrapRef}>
            <button
              ref={langBtnRef}
              type="button"
              className={`st-btn ${showLangMenu ? 'on' : ''}`}
              data-testid="lang-toggle-btn"
              aria-haspopup="menu"
              aria-expanded={showLangMenu}
              onClick={() => {
                if (onSelectLanguage) {
                  setShowLangMenu((v) => !v);
                  setShowOsnapMenu(false);
                  setShowPolarMenu(false);
                  setShowConstrMenu(false);
                } else {
                  onToggleLanguage?.();
                }
              }}
              title={`${tUi('status.lang', uiLang)} (LANGUAGE)`}
            >
              {uiLang.toUpperCase()} ▾
            </button>
            {showLangMenu && onSelectLanguage && (
              <div className="st-popover lang-pop" role="menu" data-testid="lang-picker-popover">
                <div className="st-pop-title">{tUi('status.lang', uiLang)}</div>
                {APP_LANGUAGES.map((entry) => (
                  <button
                    key={entry.code}
                    type="button"
                    role="menuitemradio"
                    aria-checked={entry.code === uiLang}
                    data-testid={`lang-opt-${entry.code}`}
                    className={`st-pop-opt ${entry.code === uiLang ? 'active' : ''}`}
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}
                    onClick={(e) => {
                      onSelectLanguage(entry.code);
                      setShowLangMenu(false);
                      if (e.detail === 0) requestAnimationFrame(() => langBtnRef.current?.focus({ preventScroll: true }));
                    }}
                  >
                    <span>{entry.nativeName}</span>
                    <span style={{ opacity: 0.7, fontSize: 10 }}>
                      {entry.code === uiLang ? '✓ ' : ''}
                      {entry.shortCode}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <button type="button" className="st-btn" onClick={onZoomExtents} title={tr('Zoom level — click for Zoom Extents (ZE)')}>
          {Math.round((activeZoom ?? doc.camera.zoom) * 100)}%
        </button>
      </div>
    </footer>
  );

  return (
    <>
      <VisibilityStatus
        entities={doc.entities}
        layers={doc.layers}
        activeSpace={doc.activeSpace}
        currentLayer={doc.currentLayer}
        layerIsolation={doc.layerIsolation}
        activeTraceId={doc.activeTraceId}
        lang={uiLang}
        onRunCommand={onRunCommand}
        onShowAllLayers={onShowAllLayers}
      />
      {footer}
    </>
  );
});
