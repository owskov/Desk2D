import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  bumpTestOverlayPaintRevision,
  bumpTestPaintRevision,
  isMutantActive,
  recordTestOverlayCommit,
  registerTestHookProviders,
  TEST_HOOKS_ENABLED,
} from '@core/testHooks';
import { BBox, bboxCenter, bboxFromRect, bboxSize, dist, isBBoxValid, Point2D } from '@geom/index';
import {
  applyDynamicGripAction,
  applyEntityGripMove,
  CadDocument,
  CameraState,
  computeQuickMeasure,
  documentBBox,
  DwgCompareResult,
  EntityGrip,
  entityMatchesBox,
  getDocumentSceneIndex,
  getDynamicBlockGrips,
  getEntityGrips,
  isEntityLocked,
  isEntityVisible,
  isLargeDocumentForIndex,
  LineEntity,
  pickBestEntity,
  resolveSnap,
  SnapResult,
} from '@core/index';
import {
  computeTiledViewportRects,
  LassoMode,
  PaperViewTransform,
  renderCadOverlay,
  renderCadScene,
  screenToWorld,
  SelectionBoxState,
  TiledPaneRect,
  worldToScreen,
} from '@renderer/index';
import { ActiveCommandState, computeCommandPreview, isObjectPickStep } from '../engine/commandRunner';

const MIN_CAMERA_ZOOM = 1e-5;
const MAX_CAMERA_ZOOM = 10000;

function ensureCanvasSize(
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
  dpr: number,
): CanvasRenderingContext2D | null {
  const targetW = Math.max(1, Math.floor(cssW * dpr));
  const targetH = Math.max(1, Math.floor(cssH * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const effDpr = typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M03_DPR_WRONG_DIVISOR') ? 1 : dpr;
  ctx.setTransform(effDpr, 0, 0, effDpr, 0, 0);
  return ctx;
}

interface ActiveGripState extends EntityGrip {
  label?: string;
  isDynamic?: boolean;
  dynKind?: 'stretch' | 'flip' | 'rotate' | 'visibility';
}

interface CadCanvasProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  activeCommand: ActiveCommandState | null;
  theme: 'dark' | 'light';
  quickMeasureActive?: boolean;
  compareOverlay?: DwgCompareResult | null;
  activeBeditBlock?: string | null;
  activeTraceName?: string | null;
  cancelToken?: number;
  zoomSignal?: { id: number; kind: 'extents' | 'window'; p1?: Point2D; p2?: Point2D } | null;
  onActiveZoomChange?: (zoom: number) => void;
  onSaveBedit?: () => void;
  onCloseBedit?: () => void;
  onExitTrace?: () => void;
  onCameraChange: (cam: CameraState) => void;
  onSelectChange: (ids: Set<string>) => void;
  onCommandPoint: (worldPt: Point2D, pickTol: number) => void;
  onPowerTrim?: (strokePts: Point2D[], extendMode: boolean) => void;
  onCommandInput?: (input: string) => void;
  onFinishOrRepeat: () => void;
  onCancelCommand: () => void;
  onGripCommit: (entityId: string, gripId: string, newPos: Point2D) => void;
  onDynamicGripCommit: (entityId: string, gripId: string, newPos: Point2D) => void;
  onCursorMove: (worldPt: Point2D) => void;
  onZoomExtents: () => void;
  onCopyClip: () => void;
  onPasteClip: () => void;
  onEraseSelected: () => void;
  onRunCommand: (cmd: string) => void;
  canvasRefExternal: React.RefObject<HTMLCanvasElement | null>;
}

function stripLeadingCommandName(cmdName: string, prompt: string): string {
  const esc = cmdName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return prompt.replace(new RegExp(`^${esc}\\s*:?\\s*`, 'i'), '');
}

export const CadCanvas: React.FC<CadCanvasProps> = ({
  doc,
  selectedIds,
  activeCommand,
  theme,
  quickMeasureActive,
  compareOverlay,
  activeBeditBlock,
  activeTraceName,
  cancelToken,
  zoomSignal,
  onActiveZoomChange,
  onSaveBedit,
  onCloseBedit,
  onExitTrace,
  onCameraChange,
  onSelectChange,
  onCommandPoint,
  onPowerTrim,
  onCommandInput,
  onFinishOrRepeat,
  onCancelCommand,
  onGripCommit,
  onDynamicGripCommit,
  onCursorMove,
  onZoomExtents,
  onCopyClip,
  onPasteClip,
  onEraseSelected,
  onRunCommand,
  canvasRefExternal,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneSnapshotRef = useRef<HTMLCanvasElement | null>(null);
  const sceneSnapshotMetaRef = useRef<{
    cam: CameraState;
    width: number;
    height: number;
    dpr: number;
    theme: 'dark' | 'light';
  } | null>(null);
  const liveCameraRef = useRef<CameraState | null>(null);
  const wheelSettleTimerRef = useRef<number | null>(null);
  const previewRafRef = useRef<number | null>(null);
  const overlayRafRef = useRef<number | null>(null);
  const mouseMoveRafRef = useRef<number | null>(null);
  const pendingMouseRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });

  const [cursorScreen, setCursorScreen] = useState<Point2D | null>(null);
  const [cursorWorld, setCursorWorld] = useState<Point2D | null>(null);
  const [snap, setSnap] = useState<SnapResult | null>(null);
  const [osnapMenu, setOsnapMenu] = useState<{ x: number; y: number } | null>(null);
  // FR-017: True one-shot OSNAP override armed via Shift+Right-Click and consumed on next pick
  const [oneShotOsnap, setOneShotOsnap] = useState<keyof CadDocument['settings']['osnapModes'] | null>(null);
  // FR-016: Interactive editable Dynamic Input (DYNMODE) HUD fields
  const [dynDist, setDynDist] = useState('');
  const [dynAng, setDynAng] = useState('');
  const [dynFieldFocused, setDynFieldFocused] = useState<'dist' | 'ang' | null>(null);
  const [dynAnchor, setDynAnchor] = useState<Point2D | null>(null);
  const dynDistRef = useRef<HTMLInputElement>(null);
  const dynAngRef = useRef<HTMLInputElement>(null);
  const cursorScreenRef = useRef<Point2D | null>(null);
  cursorScreenRef.current = cursorScreen;
  const lastPointerTypeRef = useRef<string>('mouse');
  // GAP-03: PowerTrim freehand drag stroke state during active TRIM command
  const powerTrimRef = useRef<{
    pts: Point2D[];
    screenPts: Point2D[];
    startScreen: Point2D;
    pickTol: number;
    extendMode: boolean;
    moved: boolean;
    paneId: number;
  } | null>(null);
  const [powerTrimTrail, setPowerTrimTrail] = useState<{ screenPts: Point2D[]; extendMode: boolean } | null>(null);
  const cameraRef = useRef<CameraState>(doc.camera);
  cameraRef.current = doc.camera;
  const onCameraChangeRef = useRef(onCameraChange);
  onCameraChangeRef.current = onCameraChange;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const touchPanRef = useRef<{ lastMidX: number; lastMidY: number; lastDist: number } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredGrip, setHoveredGrip] = useState<ActiveGripState | null>(null);
  const [activeGrip, setActiveGrip] = useState<ActiveGripState | null>(null);
  const [selectionBox, setSelectionBox] = useState<SelectionBoxState | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  // Tiled Model Space VPORTS active pane + secondary pane cameras
  const [activePaneIdx, setActivePaneIdx] = useState(0);
  const [paneCameras, setPaneCameras] = useState<Record<number, CameraState>>({});
  // Interactive Paper Space sheet zoom/pan transform
  const [paperView, setPaperView] = useState<PaperViewTransform>({ panX: 0, panY: 0, zoom: 1 });

  // Refs for smooth drag interactions & proportional resize scaling
  const panState = useRef<{ paneIdx: number; startScreen: Point2D; startCam: CameraState } | null>(null);
  const paperPanState = useRef<{ startScreen: Point2D; startPanX: number; startPanY: number } | null>(null);
  const trackedPoints = useRef<Point2D[]>([]);
  const hoveredLineRef = useRef<LineEntity | null>(null);
  const lastMiddleClickTime = useRef<number>(0);
  const prevSizeRef = useRef<{ width: number; height: number } | null>(null);
  const camRef = useRef<CameraState>(doc.camera);
  camRef.current = doc.camera;
  const onCamChangeRef = useRef(onCameraChange);
  onCamChangeRef.current = onCameraChange;

  // Initialize & freeze secondary pane cameras once when switching tiled VPORTS mode so VP2 never shifts while drawing!
  useEffect(() => {
    setActivePaneIdx(0);
    if (!doc.tiledVports || doc.tiledVports === 'single') {
      setPaneCameras({});
      return;
    }
    const panes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
    const frozen: Record<number, CameraState> = {};
    for (const p of panes) {
      if (p.index > 0) frozen[p.index] = { ...p.defaultCamera };
    }
    setPaneCameras(frozen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, doc.tiledVports]);

  // Reset Paper Space pan/zoom when switching layouts
  useEffect(() => {
    setPaperView({ panX: 0, panY: 0, zoom: 1 });
  }, [doc.id, doc.activeSpace]);

  // Keep StatusBar zoom readout synced to the currently active pane (or Paper Space sheet zoom)!
  useEffect(() => {
    if (!onActiveZoomChange) return;
    if (doc.activeSpace !== 'model') {
      onActiveZoomChange(paperView.zoom);
      return;
    }
    const panes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
    const active = panes[Math.min(activePaneIdx, panes.length - 1)] ?? panes[0];
    const cam = active.index === 0 ? doc.camera : (paneCameras[active.index] ?? active.defaultCamera);
    onActiveZoomChange(cam.zoom);
  }, [doc, activePaneIdx, paneCameras, paperView.zoom, size.width, size.height, onActiveZoomChange]);

  // Handle Zoom Extents / Zoom Window against the ACTIVE pane's exact dimensions (and supports ZW in Paper Space!)
  const lastZoomSignalRef = useRef<number>(0);
  useEffect(() => {
    if (!zoomSignal || zoomSignal.id === lastZoomSignalRef.current) return;
    lastZoomSignalRef.current = zoomSignal.id;
    if (doc.activeSpace !== 'model') {
      if (zoomSignal.kind === 'window' && zoomSignal.p1 && zoomSignal.p2) {
        const bw = Math.abs(zoomSignal.p2.x - zoomSignal.p1.x);
        const bh = Math.abs(zoomSignal.p2.y - zoomSignal.p1.y);
        if (bw > 8 && bh > 8) {
          const cx = (zoomSignal.p1.x + zoomSignal.p2.x) * 0.5;
          const cy = (zoomSignal.p1.y + zoomSignal.p2.y) * 0.5;
          const factor = Math.min(size.width / bw, size.height / bh) * 0.9;
          setPaperView((prev) => {
            const nextZoom = Math.max(0.35, Math.min(8, prev.zoom * factor));
            const actualScale = nextZoom / prev.zoom;
            return {
              zoom: nextZoom,
              panX: (prev.panX - (cx - size.width * 0.5)) * actualScale,
              panY: (prev.panY - (cy - size.height * 0.5)) * actualScale,
            };
          });
        }
        return;
      }
      setPaperView({ panX: 0, panY: 0, zoom: 1 });
      return;
    }
    const panes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
    const pane = panes[Math.min(activePaneIdx, panes.length - 1)] ?? panes[0];
    if (zoomSignal.kind === 'window' && zoomSignal.p1 && zoomSignal.p2) {
      const bb = bboxFromRect(zoomSignal.p1, zoomSignal.p2);
      const sz = bboxSize(bb);
      const c = bboxCenter(bb);
      if (sz.width < 1e-3 || sz.height < 1e-3) return;
      const zoom = Math.max(
        MIN_CAMERA_ZOOM,
        Math.min(MAX_CAMERA_ZOOM, Math.min(pane.w / sz.width, pane.h / sz.height) * 0.92),
      );
      if (pane.index === 0) onCamChangeRef.current({ x: c.x, y: c.y, zoom });
      else setPaneCameras((prev) => ({ ...prev, [pane.index]: { x: c.x, y: c.y, zoom } }));
      return;
    }
    const bb = documentBBox(doc);
    let nextCam: CameraState = { x: 0, y: 0, zoom: 2 };
    if (isBBoxValid(bb)) {
      const sz = bboxSize(bb);
      const c = bboxCenter(bb);
      const zoom = Math.max(
        MIN_CAMERA_ZOOM,
        Math.min(MAX_CAMERA_ZOOM, Math.min(pane.w / Math.max(sz.width, 10), pane.h / Math.max(sz.height, 10)) * 0.85),
      );
      nextCam = { x: c.x, y: c.y, zoom };
    }
    if (pane.index === 0) onCamChangeRef.current(nextCam);
    else setPaneCameras((prev) => ({ ...prev, [pane.index]: nextCam }));
  }, [zoomSignal, doc, activePaneIdx, size.width, size.height]);

  // Escape / cancel signal from App clears any active grip drag or selection box immediately!
  useEffect(() => {
    if (cancelToken && cancelToken > 0) {
      powerTrimRef.current = null;
      setPowerTrimTrail(null);
      setActiveGrip(null);
      setHoveredGrip(null);
      setSelectionBox(null);
      setContextMenu(null);
      setSnap(null);
      trackedPoints.current = [];
    }
  }, [cancelToken]);

  // Clear stuck PowerTrim drag if mouseup occurs outside the canvas
  useEffect(() => {
    const onWinMouseUp = () => {
      if (powerTrimRef.current) {
        powerTrimRef.current = null;
        setPowerTrimTrail(null);
      }
    };
    window.addEventListener('mouseup', onWinMouseUp);
    return () => window.removeEventListener('mouseup', onWinMouseUp);
  }, []);

  // Clear snap & OTrack points when returning to idle
  useEffect(() => {
    if (!activeCommand && !activeGrip) {
      setSnap(null);
      trackedPoints.current = [];
      setDynAnchor(null);
      setDynFieldFocused(null);
      setDynDist('');
      setDynAng('');
    }
  }, [activeCommand, activeGrip]);

  // FR-016: Capture Tab or numeric/sign keystrokes during base-point commands to focus Dynamic Input HUD directly
  useEffect(() => {
    const dynActive =
      doc.activeSpace === 'model' &&
      doc.settings.dynInput &&
      !doc.settings.suppressCursorBadges &&
      Boolean(activeCommand?.basePoint) &&
      Boolean(onCommandInput);
    if (!dynActive) return;

    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const ae = document.activeElement;
      if (ae === dynDistRef.current || ae === dynAngRef.current) return;
      // Only capture when focus is on the document body or inside the canvas (never hijack buttons, panels, or inputs!)
      if (ae && ae !== document.body && !containerRef.current?.contains(ae)) return;
      const isTab = e.key === 'Tab';
      const isNumLead = e.key.length === 1 && /^[0-9.\-]$/.test(e.key);
      if (!isTab && !isNumLead) return;
      if (!dynDistRef.current) return;

      e.preventDefault();
      e.stopPropagation();
      setDynAnchor((prev) => prev ?? cursorScreenRef.current ?? { x: sizeRef.current.width * 0.5, y: sizeRef.current.height * 0.5 });
      if (isNumLead) {
        setDynDist(e.key);
        dynDistRef.current.focus();
      } else {
        dynDistRef.current.focus();
        dynDistRef.current.select();
      }
    };
    window.addEventListener('keydown', onKeyDownCapture, true);
    return () => window.removeEventListener('keydown', onKeyDownCapture, true);
  }, [doc.activeSpace, doc.settings.dynInput, doc.settings.suppressCursorBadges, activeCommand?.basePoint, onCommandInput]);

  // Observe container resize & scale zoom proportionally so fitted views stay inside viewport
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const next = { width: Math.max(100, Math.floor(rect.width)), height: Math.max(100, Math.floor(rect.height)) };
      const prev = prevSizeRef.current;
      if (prev && (Math.abs(next.width - prev.width) > 4 || Math.abs(next.height - prev.height) > 4)) {
        const scale = Math.min(next.width / prev.width, next.height / prev.height);
        if (Number.isFinite(scale) && scale > 0.2 && scale < 5 && Math.abs(scale - 1) > 0.01) {
          const cur = camRef.current;
          onCamChangeRef.current({
            ...cur,
            zoom: Math.max(MIN_CAMERA_ZOOM, Math.min(MAX_CAMERA_ZOOM, cur.zoom * scale)),
          });
        }
      }
      prevSizeRef.current = next;
      setSize(next);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Pane geometry helpers (identical coordinate system for Single & Split VPORTS!)
  const isHeavySingleModel =
    doc.activeSpace === 'model' &&
    (!doc.tiledVports || doc.tiledVports === 'single') &&
    isLargeDocumentForIndex(doc);

  const getPanes = (): TiledPaneRect[] => computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);

  const getPaneCamera = (pane: TiledPaneRect): CameraState => {
    if (pane.index === 0) return liveCameraRef.current ?? doc.camera;
    return paneCameras[pane.index] ?? pane.defaultCamera;
  };

  const getPaneAtScreen = (sp: Point2D): TiledPaneRect => {
    const panes = getPanes();
    const hit = panes.find((p) => sp.x >= p.x && sp.x <= p.x + p.w && sp.y >= p.y && sp.y <= p.y + p.h);
    return hit ?? panes[Math.min(activePaneIdx, panes.length - 1)] ?? panes[0];
  };

  const getActivePane = (): TiledPaneRect => {
    const panes = getPanes();
    return panes[Math.min(activePaneIdx, panes.length - 1)] ?? panes[0];
  };

  const paneScreenToWorld = (sp: Point2D, pane: TiledPaneRect): Point2D => {
    const scaleFix = typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M03_DPR_WRONG_DIVISOR') ? Math.max(window.devicePixelRatio || 1, 1.25) : 1;
    return screenToWorld(
      { x: (sp.x - pane.x) / scaleFix, y: (sp.y - pane.y) / scaleFix },
      getPaneCamera(pane),
      pane.w,
      pane.h,
    );
  };

  const paneWorldToScreen = (wp: Point2D, pane: TiledPaneRect): Point2D => {
    const local = worldToScreen(wp, getPaneCamera(pane), pane.w, pane.h);
    return { x: local.x + pane.x, y: local.y + pane.y };
  };

  // Post-commit test probe registration (stripped completely in production builds!)
  useLayoutEffect(() => {
    if (!TEST_HOOKS_ENABLED) return;
    recordTestOverlayCommit({
      snap: snap ? { kind: String(snap.kind ?? 'none'), point: { ...snap.point } } : null,
      selectionBox: selectionBox
        ? {
            startWorld: { ...selectionBox.startWorld },
            endWorld: { ...selectionBox.endWorld },
            crossing: selectionBox.crossing,
          }
        : null,
      activeGrip: activeGrip
        ? {
            entityId: activeGrip.entityId,
            gripIndex: Number(activeGrip.gripId) || 0,
            kind: activeGrip.isDynamic ? String(activeGrip.dynKind ?? 'dynamic') : 'standard',
            point: { ...activeGrip.point },
          }
        : null,
      hoveredId,
    });
  }, [snap, selectionBox, activeGrip, hoveredId]);

  useLayoutEffect(() => {
    if (!TEST_HOOKS_ENABLED) return;
    registerTestHookProviders({
      worldToScreen: (wx: number, wy: number, paneIdx = 0) => {
        const panes = getPanes();
        const pane = panes.find((p) => p.index === paneIdx) ?? panes[0];
        if (!pane) return null;
        return paneWorldToScreen({ x: wx, y: wy }, pane);
      },
      screenToWorld: (sx: number, sy: number, paneIdx = 0) => {
        const panes = getPanes();
        const pane = panes.find((p) => p.index === paneIdx) ?? panes[0];
        if (!pane) return null;
        return paneScreenToWorld({ x: sx, y: sy }, pane);
      },
      getPaneRects: () => getPanes().map((p) => ({ index: p.index, x: p.x, y: p.y, w: p.w, h: p.h })),
    });
  });

  // Overlay drawing helper — renders ONLY the lightweight interactive overlay canvas (< 0.3 ms!)
  const drawOverlayRef = useRef<(camOverride?: CameraState | null) => void>(() => {});
  drawOverlayRef.current = (camOverride?: CameraState | null) => {
    const overlayCanvas = overlayCanvasRef.current;
    if (!overlayCanvas) return;
    const dpr = window.devicePixelRatio || 1;
    const ctx = ensureCanvasSize(overlayCanvas, size.width, size.height, dpr);
    if (!ctx) return;

    ctx.clearRect(0, 0, size.width, size.height);

    const activeCam = camOverride ?? liveCameraRef.current;
    const renderDoc = activeCam ? { ...doc, camera: activeCam } : doc;

    // Compute preview entities (active command OR active grip / dynamic block grip drag!)
    let previewEntities: typeof doc.entities = [];
    let rubberBands: { p1: Point2D; p2: Point2D; color?: string; dashed?: boolean }[] = [];

    const effectiveCursor = snap ? snap.point : cursorWorld;
    if (activeGrip && effectiveCursor) {
      const target = doc.entities.find((e) => e.id === activeGrip.entityId);
      if (target) {
        if (activeGrip.isDynamic && target.type === 'insert') {
          previewEntities = [applyDynamicGripAction(target, activeGrip.gripId, effectiveCursor, doc)];
        } else {
          previewEntities = [applyEntityGripMove(target, activeGrip.gripId, effectiveCursor)];
        }
        rubberBands = [{ p1: activeGrip.point, p2: effectiveCursor, color: '#f59e0b' }];
      }
    } else if (activeCommand && effectiveCursor) {
      const prev = computeCommandPreview(activeCommand, effectiveCursor, doc);
      previewEntities = prev.entities;
      rubberBands = prev.rubberBands;
    }

    const qmOverlay =
      quickMeasureActive && cursorWorld && cursorScreen && !activeCommand && doc.activeSpace === 'model'
        ? computeQuickMeasure(cursorWorld, doc)
        : null;

    let lassoOrFence: { points: Point2D[]; mode: LassoMode } | null = null;
    if (
      activeCommand &&
      (activeCommand.name === 'LASSO' || activeCommand.name === 'FENCE') &&
      activeCommand.points.length >= 1
    ) {
      const pts = effectiveCursor ? [...activeCommand.points, effectiveCursor] : activeCommand.points;
      const lMode: LassoMode =
        activeCommand.name === 'FENCE' ? 'fence' : activeCommand.mode === 'window' ? 'lasso-window' : 'lasso-crossing';
      lassoOrFence = { points: pts, mode: lMode };
    }

    const overlayDoc =
      activeCommand?.pendingBlockDef && activeCommand.pendingText && !renderDoc.blocks[activeCommand.pendingText]
        ? {
            ...renderDoc,
            blocks: { ...renderDoc.blocks, [activeCommand.pendingText]: activeCommand.pendingBlockDef },
          }
        : renderDoc;

    renderCadOverlay(ctx, size.width, size.height, overlayDoc, {
      selectedIds,
      hoveredId,
      hoveredGrip,
      activeGrip,
      previewEntities,
      rubberBands,
      selectionBox,
      snap,
      cursorScreen,
      cursorWorld,
      basePoint: activeGrip ? activeGrip.point : activeCommand?.basePoint ?? null,
      activeCommand: activeCommand?.name ?? null,
      theme,
      showCrosshair: doc.activeSpace === 'model' && !panState.current && activeCommand?.name !== 'PAN',
      quickMeasure: qmOverlay,
      compareOverlay: compareOverlay ?? null,
      lassoOrFence,
      activePaneIdx,
      paneCameras,
      paperView,
    });
  };

  // Instant 120 FPS bitmap preview blit during pan drag & rapid wheel zoom on heavy drawings
  const paintFastScenePreview = useCallback(
    (nextCam: CameraState) => {
      const canvas = canvasRefExternal.current;
      const snapCanvas = sceneSnapshotRef.current;
      const meta = sceneSnapshotMetaRef.current;
      if (!canvas || !snapCanvas || !meta || meta.width !== size.width || meta.height !== size.height) return;
      const dpr = window.devicePixelRatio || 1;
      const ctx = ensureCanvasSize(canvas, size.width, size.height, dpr);
      if (!ctx) return;

      ctx.fillStyle = theme === 'dark' ? '#12151c' : '#f8fafc';
      ctx.fillRect(0, 0, size.width, size.height);

      const scale = nextCam.zoom / meta.cam.zoom;
      const dx = (meta.cam.x - nextCam.x) * nextCam.zoom;
      const dy = -(meta.cam.y - nextCam.y) * nextCam.zoom;
      ctx.save();
      ctx.translate(size.width * 0.5 + dx, size.height * 0.5 + dy);
      ctx.scale(scale, scale);
      ctx.translate(-size.width * 0.5, -size.height * 0.5);
      ctx.drawImage(snapCanvas, 0, 0, size.width, size.height);
      ctx.restore();

      drawOverlayRef.current(nextCam);
    },
    [canvasRefExternal, size.width, size.height, theme],
  );

  const scheduleInteractivePreview = useCallback(
    (nextCam: CameraState) => {
      liveCameraRef.current = nextCam;
      if (previewRafRef.current === null) {
        previewRafRef.current = window.requestAnimationFrame(() => {
          previewRafRef.current = null;
          if (liveCameraRef.current) {
            paintFastScenePreview(liveCameraRef.current);
          }
        });
      }
    },
    [paintFastScenePreview],
  );

  const commitLiveCamera = useCallback(() => {
    if (wheelSettleTimerRef.current !== null) {
      window.clearTimeout(wheelSettleTimerRef.current);
      wheelSettleTimerRef.current = null;
    }
    if (previewRafRef.current !== null) {
      window.cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = null;
    }
    const finalCam = liveCameraRef.current;
    if (finalCam) {
      liveCameraRef.current = null;
      onCamChangeRef.current(finalCam);
    }
  }, []);

  // Cleanup any pending RAFs / wheel settle timers on unmount
  useEffect(() => {
    return () => {
      if (wheelSettleTimerRef.current !== null) window.clearTimeout(wheelSettleTimerRef.current);
      if (previewRafRef.current !== null) window.cancelAnimationFrame(previewRafRef.current);
      if (overlayRafRef.current !== null) window.cancelAnimationFrame(overlayRafRef.current);
      if (mouseMoveRafRef.current !== null) window.cancelAnimationFrame(mouseMoveRafRef.current);
    };
  }, []);

  const updatePaneCamera = (paneIdx: number, cam: CameraState, interactive = false) => {
    if (paneIdx === 0) {
      if (interactive && isHeavySingleModel && sceneSnapshotRef.current && sceneSnapshotMetaRef.current) {
        scheduleInteractivePreview(cam);
        return;
      }
      liveCameraRef.current = null;
      onCameraChange(cam);
    } else {
      setPaneCameras((prev) => ({ ...prev, [paneIdx]: cam }));
    }
  };

  // PASS 1: Scene Layer Render Effect — ONLY runs when geometry, camera, selection, theme, or viewport layout changes!
  // Moving the cursor, hovering, snapping, or drawing rubberbands NEVER triggers this pass!
  useEffect(() => {
    const canvas = canvasRefExternal.current;
    if (!canvas) return;
    liveCameraRef.current = null;
    const dpr = window.devicePixelRatio || 1;
    const ctx = ensureCanvasSize(canvas, size.width, size.height, dpr);
    if (!ctx) return;

    renderCadScene(ctx, size.width, size.height, doc, {
      selectedIds,
      hoveredId: null,
      hoveredGrip: null,
      activeGrip: null,
      previewEntities: [],
      rubberBands: [],
      selectionBox: null,
      snap: null,
      cursorScreen: null,
      cursorWorld: null,
      basePoint: null,
      activeCommand: null,
      theme,
      showCrosshair: false,
      quickMeasure: null,
      compareOverlay: compareOverlay ?? null,
      lassoOrFence: null,
      activePaneIdx,
      paneCameras,
      paperView,
    });

    // Capture crisp bitmap snapshot for instant 120 FPS pan/zoom preview on large drawings
    if (isHeavySingleModel && typeof document !== 'undefined') {
      let snapCanvas = sceneSnapshotRef.current;
      if (!snapCanvas) {
        snapCanvas = document.createElement('canvas');
        sceneSnapshotRef.current = snapCanvas;
      }
      if (snapCanvas.width !== canvas.width || snapCanvas.height !== canvas.height) {
        snapCanvas.width = canvas.width;
        snapCanvas.height = canvas.height;
      }
      const snapCtx = snapCanvas.getContext('2d');
      if (snapCtx) {
        snapCtx.setTransform(1, 0, 0, 1, 0, 0);
        snapCtx.clearRect(0, 0, snapCanvas.width, snapCanvas.height);
        snapCtx.drawImage(canvas, 0, 0);
        sceneSnapshotMetaRef.current = {
          cam: { ...doc.camera },
          width: size.width,
          height: size.height,
          dpr,
          theme,
        };
      }
    } else {
      sceneSnapshotMetaRef.current = null;
    }
    if (TEST_HOOKS_ENABLED) {
      bumpTestPaintRevision(activePaneIdx);
    }
  }, [
    size,
    doc,
    selectedIds,
    theme,
    compareOverlay,
    activePaneIdx,
    paneCameras,
    paperView,
    canvasRefExternal,
    isHeavySingleModel,
  ]);

  // PASS 2: Lightweight Overlay Render Effect (RAF-coalesced) — crosshair, hover, grips, snap, rubberband, box select
  useEffect(() => {
    if (overlayRafRef.current !== null) {
      window.cancelAnimationFrame(overlayRafRef.current);
    }
    overlayRafRef.current = window.requestAnimationFrame(() => {
      overlayRafRef.current = null;
      drawOverlayRef.current();
      if (TEST_HOOKS_ENABLED) {
        bumpTestOverlayPaintRevision();
      }
    });
  }, [
    size,
    doc,
    selectedIds,
    hoveredId,
    hoveredGrip,
    activeGrip,
    selectionBox,
    snap,
    cursorScreen,
    cursorWorld,
    activeCommand,
    theme,
    quickMeasureActive,
    activePaneIdx,
    paneCameras,
    paperView,
  ]);

  const getLocalScreenPt = (e: React.MouseEvent): Point2D => {
    const rect = containerRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const findGripAtScreen = (sp: Point2D, pane: TiledPaneRect): ActiveGripState | null => {
    if (selectedIds.size === 0 || selectedIds.size > 40 || activeCommand) return null;
    for (const e of doc.entities) {
      if (!selectedIds.has(e.id) || isEntityLocked(e, doc)) continue;
      // Check Dynamic Block grips FIRST (cyan diamonds/arrows/circles)
      if (e.type === 'insert') {
        for (const dg of getDynamicBlockGrips(e, doc)) {
          const gs = paneWorldToScreen(dg.point, pane);
          if (Math.hypot(gs.x - sp.x, gs.y - sp.y) <= 10) {
            return {
              entityId: dg.entityId,
              gripId: dg.gripId,
              point: dg.point,
              kind: 'vertex',
              label: dg.label,
              isDynamic: true,
              dynKind: dg.kind,
            };
          }
        }
      }
      for (const g of getEntityGrips(e)) {
        const gs = paneWorldToScreen(g.point, pane);
        if (Math.hypot(gs.x - sp.x, gs.y - sp.y) <= 8) return g;
      }
    }
    return null;
  };

  const findEntityAtWorld = (wp: Point2D, camZoom: number): string | null => {
    const tol = 8 / Math.max(camZoom, 1e-6);
    return pickBestEntity(doc, wp, tol)?.id ?? null;
  };

  const applyBoxSelection = (box: BBox, crossing: boolean, shiftKey: boolean) => {
    const matched = new Set<string>(shiftKey ? Array.from(selectedIds) : []);
    const directIds = new Set<string>();
    const hitGroups = new Set<string>();
    const visitEnt = (ent: CadDocument['entities'][number]) => {
      if (!isEntityVisible(ent, doc)) return;
      if (entityMatchesBox(ent, box, crossing, doc)) {
        if (ent.groupId) hitGroups.add(ent.groupId);
        else directIds.add(ent.id);
      }
    };
    if (isLargeDocumentForIndex(doc)) {
      const idx = getDocumentSceneIndex(doc);
      idx.topBvh.forEachIntersecting(box.minX, box.minY, box.maxX, box.maxY, (entIdx) => {
        visitEnt(doc.entities[entIdx]);
      });
    } else {
      for (const ent of doc.entities) visitEnt(ent);
    }
    for (const id of directIds) {
      if (shiftKey && selectedIds.has(id)) matched.delete(id);
      else matched.add(id);
    }
    for (const gid of hitGroups) {
      const members = doc.entities
        .filter((ent) => ent.groupId === gid && isEntityVisible(ent, doc))
        .map((ent) => ent.id);
      const allSelected = shiftKey && members.length > 0 && members.every((id) => selectedIds.has(id));
      for (const id of members) {
        if (allSelected) matched.delete(id);
        else matched.add(id);
      }
    }
    onSelectChange(matched);
  };

  const buildSnapDoc = (baseDoc: CadDocument): CadDocument =>
    oneShotOsnap
      ? {
          ...baseDoc,
          settings: {
            ...baseDoc.settings,
            osnapEnabled: true,
            osnapModes: {
              endpoint: oneShotOsnap === 'endpoint',
              midpoint: oneShotOsnap === 'midpoint',
              center: oneShotOsnap === 'center',
              geometricCenter: oneShotOsnap === 'geometricCenter',
              intersection: oneShotOsnap === 'intersection',
              quadrant: oneShotOsnap === 'quadrant',
              perpendicular: oneShotOsnap === 'perpendicular',
              tangent: oneShotOsnap === 'tangent',
              nearest: oneShotOsnap === 'nearest',
              node: oneShotOsnap === 'node',
              insertion: oneShotOsnap === 'insertion',
              extension: oneShotOsnap === 'extension',
              parallel: oneShotOsnap === 'parallel',
            },
          },
        }
      : baseDoc;

  const processMouseMoveRef = useRef<(clientX: number, clientY: number) => void>(() => {});
  processMouseMoveRef.current = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sp: Point2D = { x: clientX - rect.left, y: clientY - rect.top };
    setCursorScreen(sp);

    if (doc.activeSpace !== 'model') {
      if (paperPanState.current) {
        setPaperView((prev) => ({
          ...prev,
          panX: paperPanState.current!.startPanX + (sp.x - paperPanState.current!.startScreen.x),
          panY: paperPanState.current!.startPanY + (sp.y - paperPanState.current!.startScreen.y),
        }));
      }
      return;
    }

    // Active pan drag (on whichever pane initiated the pan!)
    if (panState.current) {
      const dx = (sp.x - panState.current.startScreen.x) / panState.current.startCam.zoom;
      const dy = (sp.y - panState.current.startScreen.y) / panState.current.startCam.zoom;
      updatePaneCamera(
        panState.current.paneIdx,
        {
          ...panState.current.startCam,
          x: panState.current.startCam.x - dx,
          y: panState.current.startCam.y + dy,
        },
        true,
      );
      return;
    }

    // Always use the pane actually under the cursor during active commands so cross-pane VPORTS picks stay exact!
    const pane = activeGrip || selectionBox ? getActivePane() : getPaneAtScreen(sp);
    const paneCam = getPaneCamera(pane);
    const wp = paneScreenToWorld(sp, pane);
    setCursorWorld(wp);

    // GAP-03: PowerTrim freehand drag stroke update during TRIM (locked to initial viewport pane)
    if (powerTrimRef.current) {
      const st = powerTrimRef.current;
      const allPanes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
      const lockedPane = allPanes.find((p) => p.index === st.paneId) ?? getActivePane();
      const lockedWp = paneScreenToWorld(sp, lockedPane);
      const lastSp = st.screenPts[st.screenPts.length - 1];
      if (!st.moved && Math.hypot(sp.x - st.startScreen.x, sp.y - st.startScreen.y) >= 6) {
        st.moved = true;
      }
      if (st.moved && Math.hypot(sp.x - lastSp.x, sp.y - lastSp.y) >= 3) {
        st.pts.push(lockedWp);
        st.screenPts.push(sp);
        setPowerTrimTrail({ screenPts: [...st.screenPts], extendMode: st.extendMode });
      }
      onCursorMove(lockedWp);
      return;
    }

    // Selection box drag update
    if (selectionBox) {
      const startSp = paneWorldToScreen(selectionBox.startWorld, pane);
      const crossing = sp.x < startSp.x;
      setSelectionBox({ ...selectionBox, endWorld: wp, crossing });
      onCursorMove(wp);
      return;
    }

    // Object-pick command steps (TRIM, OFFSET pick, DIMRADIUS, CENTERMARK, verb-noun SELECT, etc.):
    // Bypass OSNAP / Polar / Ortho / Grid so rim clicks on circles/arcs are NEVER hijacked to center!
    if (activeCommand && isObjectPickStep(activeCommand)) {
      setSnap(null);
      onCursorMove(wp);
      setHoveredGrip(null);
      setHoveredId(findEntityAtWorld(wp, paneCam.zoom));
      return;
    }

    // Acquire hovered line reference for Parallel (PAR) OSNAP when hovering close to a line
    if (doc.settings.osnapEnabled && doc.settings.osnapModes.parallel) {
      const hitId = findEntityAtWorld(wp, paneCam.zoom);
      if (hitId) {
        const hitEnt = doc.entities.find((ent) => ent.id === hitId);
        if (hitEnt && hitEnt.type === 'line') {
          hoveredLineRef.current = hitEnt;
        }
      }
    }

    // Active command or active grip -> run full OSNAP/Extended/Isoplane/Polar/Ortho/OTrack resolver!
    if (activeCommand || activeGrip) {
      const basePt = activeGrip ? activeGrip.point : activeCommand?.basePoint ?? null;
      const exclude = activeGrip ? new Set([activeGrip.entityId]) : undefined;
      const snapDoc = buildSnapDoc(doc);
      const res = resolveSnap(
        wp,
        snapDoc,
        paneCam.zoom,
        basePt,
        trackedPoints.current,
        exclude,
        hoveredLineRef.current,
      );
      setSnap(res);
      onCursorMove(res.point);

      // Acquire OTrack reference points when hovering strong OSNAP markers
      if (
        doc.settings.otrack &&
        res.kind &&
        ['endpoint', 'midpoint', 'center', 'quadrant', 'intersection', 'insertion'].includes(res.kind)
      ) {
        const list = trackedPoints.current;
        if (!list.some((p) => dist(p, res.point) < 1e-3)) {
          trackedPoints.current = [...list.slice(-3), res.point];
        }
      }
      setHoveredId(null);
      setHoveredGrip(null);
      return;
    }

    // Idle mode -> check grips & entity hover
    setSnap(null);
    onCursorMove(wp);
    const grip = findGripAtScreen(sp, pane);
    setHoveredGrip(grip);
    setHoveredId(grip ? null : findEntityAtWorld(wp, paneCam.zoom));
  };

  // Coalesce high-frequency (e.g. 1000 Hz) mousemove bursts to at most 1 hit-test / snap per display frame
  const handleMouseMove = (e: React.MouseEvent) => {
    pendingMouseRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (mouseMoveRafRef.current === null) {
      mouseMoveRafRef.current = window.requestAnimationFrame(() => {
        mouseMoveRafRef.current = null;
        const pt = pendingMouseRef.current;
        pendingMouseRef.current = null;
        if (pt) processMouseMoveRef.current(pt.clientX, pt.clientY);
      });
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    setContextMenu(null);
    setOsnapMenu(null);
    // FR-018: Palm rejection — ignore single-finger touch drawing clicks when stylusOnlyDraw is enabled
    if (doc.settings.stylusOnlyDraw && lastPointerTypeRef.current === 'touch' && e.button === 0) {
      return;
    }
    const sp = getLocalScreenPt(e);

    // Paper Space interaction: route ZW (Zoom Window) clicks to the active ZOOM command; otherwise pan!
    if (doc.activeSpace !== 'model' && !(typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M14_PAPER_SPACE_ALLOW_DRAW'))) {
      if (e.button === 0 && activeCommand?.name === 'ZOOM') {
        onCommandPoint(sp, 1);
        return;
      }
      if (e.button === 1 || e.button === 0) {
        paperPanState.current = { startScreen: sp, startPanX: paperView.panX, startPanY: paperView.panY };
      }
      return;
    }

    const clickedPane = getPaneAtScreen(sp);
    const pane = activeCommand || activeGrip || selectionBox ? getActivePane() : clickedPane;
    if (clickedPane.index !== activePaneIdx && !activeGrip && !selectionBox) {
      setActivePaneIdx(clickedPane.index);
    }
    const targetPane = !activeGrip && !selectionBox ? clickedPane : pane;
    const paneCam = getPaneCamera(targetPane);

    // Middle mouse button -> pan (or double-click middle mouse -> Zoom Extents!)
    if (e.button === 1 || (e.button === 0 && activeCommand?.name === 'PAN')) {
      e.preventDefault();
      if (e.button === 1) {
        const now = Date.now();
        if (now - lastMiddleClickTime.current < 320) {
          if (targetPane.index === 0) onZoomExtents();
          else setPaneCameras((prev) => { const n = { ...prev }; delete n[targetPane.index]; return n; });
          lastMiddleClickTime.current = 0;
          return;
        }
        lastMiddleClickTime.current = now;
      }
      panState.current = { paneIdx: targetPane.index, startScreen: sp, startCam: { ...paneCam } };
      return;
    }

    // Right click handled by onContextMenu / finish
    if (e.button === 2) return;

    const wp = paneScreenToWorld(sp, targetPane);
    const pickTol = 10 / Math.max(paneCam.zoom, 1e-6);
    if (liveCameraRef.current) commitLiveCamera();

    // Finish active grip move (standard OR Dynamic Block stretch/rotate!)
    if (activeGrip) {
      // Resolve snap freshly against THIS clicked pane & camera (fixes DEFECT-04 stale frame-coalesced snap race!)
      const gripSnapDoc = buildSnapDoc(doc);
      const freshGripSnap =
        typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M04_SNAP_DISABLED')
          ? { point: wp, kind: null }
          : resolveSnap(
              wp,
              gripSnapDoc,
              paneCam.zoom,
              activeGrip.point,
              trackedPoints.current,
              new Set([activeGrip.entityId]),
              hoveredLineRef.current,
            );
      const rawTargetPt = freshGripSnap.point;
      const targetPt =
        typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M02_GRIP_DROP_OFFSET')
          ? { x: rawTargetPt.x + 25, y: rawTargetPt.y }
          : rawTargetPt;
      if (activeGrip.isDynamic) {
        onDynamicGripCommit(activeGrip.entityId, activeGrip.gripId, targetPt);
      } else {
        onGripCommit(activeGrip.entityId, activeGrip.gripId, targetPt);
      }
      setActiveGrip(null);
      setSnap(null);
      trackedPoints.current = [];
      return;
    }

    // Active command click
    if (activeCommand) {
      // GAP-03: In TRIM (outside FENCE mode), arm PowerTrim drag so click trims single segment & drag trims continuously!
      if (activeCommand.name === 'TRIM' && activeCommand.mode !== 'FENCE' && onPowerTrim) {
        powerTrimRef.current = {
          pts: [wp],
          screenPts: [sp],
          startScreen: sp,
          pickTol,
          extendMode: e.shiftKey,
          moved: false,
          paneId: clickedPane.index,
        };
        return;
      }
      if (isObjectPickStep(activeCommand)) {
        // Object-pick step: pass raw world click coordinate so OSNAP never hijacks rim picks!
        onCommandPoint(wp, pickTol);
      } else {
        // Point-entry step: resolve snap freshly against THIS clicked pane's camera & honor one-shot OSNAP override!
        const cmdSnapDoc = buildSnapDoc(doc);
        const freshSnap =
          typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M04_SNAP_DISABLED')
            ? { point: wp, kind: null }
            : resolveSnap(
              wp,
              cmdSnapDoc,
              paneCam.zoom,
              activeCommand.basePoint ?? null,
              trackedPoints.current,
              undefined,
              hoveredLineRef.current,
            );
        onCommandPoint(freshSnap.point, pickTol);
      }
      trackedPoints.current = [];
      return;
    }

    // Idle mode: check if finishing a click-click selection box (supports full groups + Shift group toggle!)
    if (selectionBox) {
      const box = bboxFromRect(selectionBox.startWorld, wp);
      const startSp = paneWorldToScreen(selectionBox.startWorld, targetPane);
      const freshCrossing = sp.x < startSp.x;
      const effCrossing = typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M01_CROSSING_INVERT') ? !freshCrossing : freshCrossing;
      applyBoxSelection(box, effCrossing, e.shiftKey);
      setSelectionBox(null);
      return;
    }

    // Check grip pick first (including Dynamic Block grips!)
    const grip = findGripAtScreen(sp, targetPane);
    if (grip) {
      if (grip.isDynamic && (grip.dynKind === 'flip' || grip.dynKind === 'visibility')) {
        // Flip & Visibility dynamic grips toggle immediately on a single click!
        onDynamicGripCommit(grip.entityId, grip.gripId, wp);
        return;
      }
      setActiveGrip(grip);
      return;
    }

    // Check direct entity click (auto-select entire GROUP if entity belongs to one!)
    const hitId = findEntityAtWorld(wp, paneCam.zoom);
    if (hitId) {
      const clicked = doc.entities.find((ent) => ent.id === hitId);
      const idsToToggle =
        clicked?.groupId
          ? doc.entities.filter((ent) => ent.groupId === clicked.groupId).map((ent) => ent.id)
          : [hitId];
      const next = new Set(selectedIds);
      if (e.shiftKey) {
        const already = idsToToggle.every((id) => next.has(id));
        for (const id of idsToToggle) {
          if (already) next.delete(id);
          else next.add(id);
        }
      } else {
        for (const id of idsToToggle) next.add(id);
      }
      onSelectChange(next);
      return;
    }

    // Empty space click -> begin Window (L->R blue) / Crossing (R->L green) selection box!
    setSelectionBox({ startWorld: wp, endWorld: wp, crossing: false });
  };

  const handleMouseUp = (e: React.MouseEvent) => {
    if (powerTrimRef.current && e.button === 0) {
      const st = powerTrimRef.current;
      powerTrimRef.current = null;
      setPowerTrimTrail(null);
      const sp = getLocalScreenPt(e);
      const allPanes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
      const pane = allPanes.find((p) => p.index === st.paneId) ?? getActivePane();
      const wp = paneScreenToWorld(sp, pane);
      if (st.moved && onPowerTrim) {
        onPowerTrim([...st.pts, wp], st.extendMode || e.shiftKey);
      } else {
        onCommandPoint(st.pts[0], st.pickTol);
      }
      return;
    }
    if (paperPanState.current) {
      paperPanState.current = null;
      return;
    }
    if (panState.current) {
      panState.current = null;
      commitLiveCamera();
      return;
    }
    // Also allow drag-release box selection if dragged > 12px!
    if (selectionBox && e.button === 0) {
      const sp = getLocalScreenPt(e);
      const pane = getActivePane();
      const startSp = paneWorldToScreen(selectionBox.startWorld, pane);
      if (Math.hypot(sp.x - startSp.x, sp.y - startSp.y) > 12) {
        const wp = paneScreenToWorld(sp, pane);
        const box = bboxFromRect(selectionBox.startWorld, wp);
        // Compute crossing freshly from release point so fast same-frame drags never read stale RAF state (fixes DEFECT-03!)
        const freshCrossing = sp.x < startSp.x;
        const effCrossing = typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M01_CROSSING_INVERT') ? !freshCrossing : freshCrossing;
        applyBoxSelection(box, effCrossing, e.shiftKey);
        setSelectionBox(null);
      }
    }
  };

  // Attach a non-passive native wheel listener so Ctrl+wheel / trackpad pinch can reliably call preventDefault()!
  const wheelHandlerRef = useRef<(e: WheelEvent) => void>(() => {});
  wheelHandlerRef.current = (e: WheelEvent) => {
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sp = { x: e.clientX - rect.left, y: e.clientY - rect.top };

    if (doc.activeSpace !== 'model') {
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setPaperView((prev) => ({
        ...prev,
        zoom: Math.max(0.35, Math.min(8, prev.zoom * factor)),
      }));
      return;
    }

    const pane = getPaneAtScreen(sp);
    const paneCam = getPaneCamera(pane);
    const beforeWorld = paneScreenToWorld(sp, pane);
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const nextZoom = Math.max(MIN_CAMERA_ZOOM, Math.min(MAX_CAMERA_ZOOM, paneCam.zoom * factor));
    const localX = sp.x - pane.x;
    const localY = sp.y - pane.y;
    const nextX = beforeWorld.x - (localX - pane.w * 0.5) / nextZoom;
    const nextY = beforeWorld.y + (localY - pane.h * 0.5) / nextZoom;
    const nextCam: CameraState = { x: nextX, y: nextY, zoom: nextZoom };
    if (pane.index === 0 && isHeavySingleModel && sceneSnapshotRef.current && sceneSnapshotMetaRef.current) {
      updatePaneCamera(0, nextCam, true);
      if (wheelSettleTimerRef.current !== null) window.clearTimeout(wheelSettleTimerRef.current);
      wheelSettleTimerRef.current = window.setTimeout(() => {
        wheelSettleTimerRef.current = null;
        commitLiveCamera();
      }, 95);
    } else {
      updatePaneCamera(pane.index, nextCam);
    }
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => wheelHandlerRef.current(e);
    el.addEventListener('wheel', onNativeWheel, { passive: false });

    // FR-018: Native 2-finger touch pan & midpoint-anchored pinch-zoom + palm rejection support
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const t0 = e.touches[0], t1 = e.touches[1];
        touchPanRef.current = {
          lastMidX: (t0.clientX + t1.clientX) / 2,
          lastMidY: (t0.clientY + t1.clientY) / 2,
          lastDist: Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY),
        };
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && touchPanRef.current) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const t0 = e.touches[0], t1 = e.touches[1];
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        const curDist = Math.max(1, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
        const prevLocalX = touchPanRef.current.lastMidX - rect.left;
        const prevLocalY = touchPanRef.current.lastMidY - rect.top;
        const curLocalX = midX - rect.left;
        const curLocalY = midY - rect.top;
        const ratio = curDist / Math.max(1, touchPanRef.current.lastDist);
        touchPanRef.current = { lastMidX: midX, lastMidY: midY, lastDist: curDist };

        const cam = liveCameraRef.current ?? cameraRef.current;
        const sz = sizeRef.current;
        // Keep the world point under the previous pinch midpoint anchored at the new pinch midpoint!
        const worldUnderPrev = screenToWorld({ x: prevLocalX, y: prevLocalY }, cam, sz.width, sz.height);
        const nextZoom = Math.max(MIN_CAMERA_ZOOM, Math.min(MAX_CAMERA_ZOOM, cam.zoom * ratio));
        const nextCam: CameraState = {
          x: worldUnderPrev.x - (curLocalX - sz.width * 0.5) / nextZoom,
          y: worldUnderPrev.y + (curLocalY - sz.height * 0.5) / nextZoom,
          zoom: nextZoom,
        };
        onCameraChangeRef.current(nextCam);
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) touchPanRef.current = null;
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    return () => {
      el.removeEventListener('wheel', onNativeWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
    };
  }, []);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    // FR-017: Shift + Right-Click opens instant OSNAP Override menu at cursor
    if (e.shiftKey) {
      const sp = getLocalScreenPt(e);
      setContextMenu(null);
      setOsnapMenu({ x: sp.x, y: sp.y });
      return;
    }
    setOsnapMenu(null);
    if (activeCommand) {
      onFinishOrRepeat();
      return;
    }
    if (activeGrip) {
      setActiveGrip(null);
      return;
    }
    if (selectionBox) {
      setSelectionBox(null);
      return;
    }
    // FR-013: Classic AutoCAD right-click repeats last command immediately when enabled
    if (doc.settings.rightClickRepeat) {
      onFinishOrRepeat();
      return;
    }
    const sp = getLocalScreenPt(e);
    setContextMenu({ x: sp.x, y: sp.y });
  };

  const commitDynInput = () => {
    if (!activeCommand?.basePoint || !onCommandInput) return;
    const rawDist = dynDist.trim();
    const rawAng = dynAng.trim();
    // If user typed a non-numeric command keyword (e.g. "C" for Close or "U" for Undo), forward it directly!
    if (rawDist && !Number.isFinite(Number(rawDist))) {
      onCommandInput(rawDist);
      setDynDist('');
      setDynAng('');
      setDynFieldFocused(null);
      setDynAnchor(null);
      dynDistRef.current?.blur();
      dynAngRef.current?.blur();
      return;
    }
    const base = activeCommand.basePoint;
    const livePt = snap ? snap.point : cursorWorld ?? base;
    const curD = dist(base, livePt);
    const curA = ((Math.atan2(livePt.y - base.y, livePt.x - base.x) * 180) / Math.PI + 360) % 360;
    const dVal = rawDist ? Number(rawDist) : curD;
    const aVal = rawAng ? Number(rawAng) : curA;
    if (Number.isFinite(dVal) && Number.isFinite(aVal)) {
      onCommandInput(`@${dVal}<${aVal}`);
      setDynDist('');
      setDynAng('');
      setDynFieldFocused(null);
      setDynAnchor(null);
      dynDistRef.current?.blur();
      dynAngRef.current?.blur();
    }
  };

  return (
    <div
      ref={containerRef}
      data-testid="cad-viewport"
      className={`cad-viewport ${doc.activeSpace === 'model' && activeCommand?.name !== 'PAN' ? 'crosshair-hidden' : ''}`}
      onPointerDown={(e) => {
        lastPointerTypeRef.current = e.pointerType || 'mouse';
      }}
      onMouseMove={handleMouseMove}
      onMouseDown={(e) => {
        handleMouseDown(e);
        if (oneShotOsnap && e.button === 0) setOneShotOsnap(null);
      }}
      onMouseUp={handleMouseUp}
      onMouseLeave={() => {
        if (powerTrimRef.current) {
          powerTrimRef.current = null;
          setPowerTrimTrail(null);
        }
        if (mouseMoveRafRef.current !== null) {
          window.cancelAnimationFrame(mouseMoveRafRef.current);
          mouseMoveRafRef.current = null;
        }
        pendingMouseRef.current = null;
        setCursorScreen(null);
        setCursorWorld(null);
        setSnap(null);
        setHoveredId(null);
        setHoveredGrip(null);
        if (panState.current) {
          panState.current = null;
          commitLiveCamera();
        }
        paperPanState.current = null;
      }}
      onContextMenu={handleContextMenu}
    >
      <canvas ref={canvasRefExternal} data-testid="cad-scene-canvas" className="cad-canvas" />
      <canvas ref={overlayCanvasRef} data-testid="cad-overlay-canvas" className="cad-canvas cad-canvas-overlay" />
      {powerTrimTrail && powerTrimTrail.screenPts.length >= 2 && (
        <svg
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
            zIndex: 12,
          }}
        >
          <polyline
            points={powerTrimTrail.screenPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
            fill="none"
            stroke={powerTrimTrail.extendMode ? '#22c55e' : '#ef4444'}
            strokeWidth={2.2}
            strokeDasharray="6 3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}

      {/* Stacked Canvas Banners (BEDIT / TRACE / Active Command / Paper Space) — shifts to bottom-center in split VPORTS so VP1/VP2 badges are never covered! */}
      <div
        className={`canvas-banner-stack${
          doc.activeSpace === 'model' && doc.tiledVports && doc.tiledVports !== 'single' ? ' split-vports' : ''
        }`}
      >
        {activeBeditBlock && (
          <div className="canvas-command-banner paper-banner" style={{ borderColor: '#22c55e' }}>
            <span className="cmd-badge" style={{ background: '#22c55e' }}>BEDIT</span>
            <span>Editing Block "{activeBeditBlock}" Geometry</span>
            <button type="button" className="mini-btn accent" onClick={onSaveBedit}>Save Block (BSAVE)</button>
            <button type="button" className="mini-btn" onClick={onCloseBedit}>Cancel (BCLOSE)</button>
          </div>
        )}

        {activeTraceName && doc.activeSpace === 'model' && (
          <div className="canvas-command-banner paper-banner" style={{ borderColor: '#06b6d4' }}>
            <span className="cmd-badge" style={{ background: '#06b6d4' }}>TRACE</span>
            <span>Markup Layer "{activeTraceName}" Active (new entities go to Trace)</span>
            <button type="button" className="mini-btn" onClick={onExitTrace}>Exit Trace</button>
          </div>
        )}

        {activeCommand && doc.activeSpace === 'model' && (
          <div className="canvas-command-banner">
            <span className="cmd-badge">{activeCommand.name}</span>
            <span>{stripLeadingCommandName(activeCommand.name, activeCommand.prompt)}</span>
            <button type="button" className="cmd-cancel-x" onClick={onCancelCommand} title="Cancel (Esc)">
              ✕
            </button>
          </div>
        )}

        {doc.activeSpace !== 'model' && (
          <div className="canvas-command-banner paper-banner">
            <span>Paper Space Layout ({Math.round(paperView.zoom * 100)}%) — Drag to Pan · Scroll to Zoom</span>
            {(paperView.zoom !== 1 || paperView.panX !== 0 || paperView.panY !== 0) && (
              <button type="button" className="mini-btn" onClick={() => setPaperView({ panX: 0, panY: 0, zoom: 1 })}>
                Reset Fit
              </button>
            )}
            <button type="button" className="mini-btn" onClick={() => onRunCommand('MVIEW')}>
              MVIEW Viewports
            </button>
            <button type="button" className="mini-btn accent" onClick={() => onRunCommand('PLOT')}>
              Plot / Vector PDF
            </button>
          </div>
        )}
      </div>

      {/* Right-click CAD Context Menu */}
      {contextMenu && (
        <div
          className="cad-context-menu"
          style={{ left: Math.min(contextMenu.x, size.width - 190), top: Math.min(contextMenu.y, size.height - 240) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button type="button" onClick={() => { setContextMenu(null); onFinishOrRepeat(); }}>
            Repeat Last Command <span>Enter</span>
          </button>
          <button type="button" onClick={() => { setContextMenu(null); onZoomExtents(); }}>
            Zoom Extents <span>ZE</span>
          </button>
          <div className="ctx-sep" />
          <button type="button" disabled={selectedIds.size === 0} onClick={() => { setContextMenu(null); onRunCommand('MOVE'); }}>
            Move <span>M</span>
          </button>
          <button type="button" disabled={selectedIds.size === 0} onClick={() => { setContextMenu(null); onRunCommand('COPY'); }}>
            Copy <span>CO</span>
          </button>
          <button type="button" disabled={selectedIds.size === 0} onClick={() => { setContextMenu(null); onRunCommand('ROTATE'); }}>
            Rotate <span>RO</span>
          </button>
          <button type="button" disabled={selectedIds.size === 0} onClick={() => { setContextMenu(null); onRunCommand('MIRROR'); }}>
            Mirror <span>MI</span>
          </button>
          <div className="ctx-sep" />
          <button type="button" disabled={selectedIds.size === 0} onClick={() => { setContextMenu(null); onCopyClip(); }}>
            Copy to Clipboard <span>Ctrl+C</span>
          </button>
          <button type="button" onClick={() => { setContextMenu(null); onPasteClip(); }}>
            Paste <span>Ctrl+V</span>
          </button>
          <button type="button" className="danger" disabled={selectedIds.size === 0} onClick={() => { setContextMenu(null); onEraseSelected(); }}>
            Erase Selected <span>Del</span>
          </button>
        </div>
      )}

      {/* FR-016: Interactive Editable Dynamic Input (DYNMODE) HUD near cursor (freezes on focus/hover, Tab/digit keyboard capture) */}
      {doc.activeSpace === 'model' &&
        doc.settings.dynInput &&
        !doc.settings.suppressCursorBadges &&
        activeCommand?.basePoint &&
        (dynAnchor || cursorScreen) &&
        cursorWorld &&
        onCommandInput && (() => {
          const hudPos = dynFieldFocused || dynAnchor ? (dynAnchor ?? cursorScreen!) : cursorScreen!;
          return (
          <div
            style={{
              position: 'absolute',
              left: Math.min(Math.max(8, hudPos.x + 18), Math.max(8, size.width - 195)),
              top: Math.min(Math.max(8, hudPos.y + 18), Math.max(8, size.height - 48)),
              display: 'flex',
              gap: 4,
              alignItems: 'center',
              background: 'rgba(15, 23, 42, 0.92)',
              border: '1px solid #38bdf8',
              borderRadius: 4,
              padding: '3px 6px',
              zIndex: 35,
              pointerEvents: 'auto',
              fontSize: 11,
              color: '#e2e8f0',
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseMove={(e) => e.stopPropagation()}
            onMouseEnter={() => setDynAnchor((prev) => prev ?? cursorScreen)}
            onMouseLeave={() => {
              if (!dynFieldFocused) setDynAnchor(null);
            }}
          >
            <input
              ref={dynDistRef}
              aria-label="Dynamic Distance"
              value={
                dynFieldFocused === 'dist' || dynDist
                  ? dynDist
                  : dist(activeCommand.basePoint, snap ? snap.point : cursorWorld).toFixed(doc.settings.precision)
              }
              onFocus={() => {
                setDynFieldFocused('dist');
                setDynAnchor((prev) => prev ?? cursorScreen);
              }}
              onBlur={() => {
                setDynFieldFocused((cur) => {
                  const next = cur === 'dist' ? null : cur;
                  if (next === null) setDynAnchor(null);
                  return next;
                });
              }}
              onChange={(e) => setDynDist(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  e.stopPropagation();
                  dynAngRef.current?.focus();
                  dynAngRef.current?.select();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  setDynAnchor(null);
                  commitDynInput();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setDynDist('');
                  setDynAng('');
                  setDynAnchor(null);
                  onCancelCommand();
                }
              }}
              style={{
                width: 64,
                background: '#0f172a',
                color: '#38bdf8',
                border: '1px solid #334155',
                borderRadius: 3,
                padding: '1px 4px',
                fontFamily: 'ui-monospace, Consolas, monospace',
                fontSize: 11,
              }}
            />
            <span style={{ opacity: 0.7 }}>∠</span>
            <input
              ref={dynAngRef}
              aria-label="Dynamic Angle"
              value={
                dynFieldFocused === 'ang' || dynAng
                  ? dynAng
                  : (
                      ((Math.atan2(
                        (snap ? snap.point : cursorWorld).y - activeCommand.basePoint.y,
                        (snap ? snap.point : cursorWorld).x - activeCommand.basePoint.x,
                      ) *
                        180) /
                        Math.PI +
                        360) %
                      360
                    ).toFixed(1)
              }
              onFocus={() => {
                setDynFieldFocused('ang');
                setDynAnchor((prev) => prev ?? cursorScreen);
              }}
              onBlur={() => {
                setDynFieldFocused((cur) => {
                  const next = cur === 'ang' ? null : cur;
                  if (next === null) setDynAnchor(null);
                  return next;
                });
              }}
              onChange={(e) => setDynAng(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  e.stopPropagation();
                  dynDistRef.current?.focus();
                  dynDistRef.current?.select();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  setDynAnchor(null);
                  commitDynInput();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setDynDist('');
                  setDynAng('');
                  setDynAnchor(null);
                  onCancelCommand();
                }
              }}
              style={{
                width: 52,
                background: '#0f172a',
                color: '#fbbf24',
                border: '1px solid #334155',
                borderRadius: 3,
                padding: '1px 4px',
                fontFamily: 'ui-monospace, Consolas, monospace',
                fontSize: 11,
              }}
            />
            <span>°</span>
          </div>
          );
        })()}

      {/* FR-017: Shift + Right-Click One-Shot OSNAP Override Menu */}
      {osnapMenu && (
        <div
          className="cad-context-menu"
          style={{ left: Math.min(osnapMenu.x, size.width - 200), top: Math.min(osnapMenu.y, size.height - 320) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div style={{ padding: '4px 10px', fontSize: 11, opacity: 0.65, fontWeight: 600 }}>
            ONE-SHOT OSNAP OVERRIDE {oneShotOsnap ? `(${oneShotOsnap.toUpperCase()})` : ''}
          </div>
          {(
            [
              ['Endpoint', 'endpoint'],
              ['Midpoint', 'midpoint'],
              ['Center', 'center'],
              ['Intersection', 'intersection'],
              ['Perpendicular', 'perpendicular'],
              ['Tangent', 'tangent'],
              ['Quadrant', 'quadrant'],
              ['Nearest', 'nearest'],
            ] as const
          ).map(([label, mode]) => (
            <button
              key={mode}
              type="button"
              onClick={() => {
                setOsnapMenu(null);
                setOneShotOsnap(mode);
              }}
            >
              {label} <span>{mode.slice(0, 3).toUpperCase()}</span>
            </button>
          ))}
          <div className="ctx-sep" />
          {(
            [
              ['Mid Between 2 Points', 'M2P'],
              ['From Base Offset', 'FROM'],
            ] as const
          ).map(([label, cmd]) => (
            <button
              key={cmd}
              type="button"
              onClick={() => {
                setOsnapMenu(null);
                if (activeCommand && onCommandInput) onCommandInput(cmd);
                else onRunCommand(cmd);
              }}
            >
              {label} <span>{cmd}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
