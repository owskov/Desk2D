import React, { useEffect, useMemo, useRef, useState } from 'react';
import { isBBoxValid, parsePatFile, Point2D, pt } from '@geom/index';
import {
  addDynamicBlockParam,
  BlockDefinition,
  CadDocument,
  createId,
  detectHardwareCapabilities,
  dispatchWorkerOrFallback,
  entityBBox,
  ExpandedSymbolCategory,
  joinEntities,
  parseLffFont,
  recordRecentSymbolIds,
  searchSymbolLibrary,
  SectionStyle,
  StrokeFontFamily,
} from '@core/index';
import { isMutantActive } from '@core/testHooks';
import { SymbolSvgPreview } from './SymbolPreview';
import {
  analyzeNestCandidates,
  applyKerfCompensation,
  CAM_TOOL_LIBRARY,
  CamCutterComp,
  CamDrillCycle,
  CamPostProcessor,
  exportDocumentToGcode,
  GcodeSimulationResult,
  generateFingerJointPanel,
  generateTabAndSlotPair,
  getDefaultCamParamsForUnits,
  nestParts2D,
  simulateGcodeToolpath,
} from '@cam/index';
import {
  generateElectricalCrossRefReport,
  METRIC_FASTENER_TABLE,
  METRIC_SIZES,
  MetricSize,
  PARAMETRIC_STANDARD_PART_COUNT,
  searchParametricStandardParts,
  StandardPartKind,
} from '@niche/index';
import { applyJsPluginDelta, runSandboxedJsPlugin, tryApplyJsPluginDelta } from '@scripting/index';

export type V4StudioTab = 'cam' | 'dynblock' | 'styles' | 'js' | 'symbols';

interface V4StudioDialogProps {
  doc: CadDocument;
  selectedIds: ReadonlySet<string>;
  initialTab?: V4StudioTab;
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    nextSelection?: Set<string>,
    onOutcome?: (applied: boolean) => void,
  ) => void;
  onStartPlaceSymbol?: (block: BlockDefinition, displayName: string, scale: number, rotDeg: number) => void;
  onOpenStandardParts?: (kind?: StandardPartKind) => void;
  onZoomExtents?: () => void;
  onZoomWindow?: (p1: Point2D, p2: Point2D) => void;
  onDownloadText: (fileName: string, content: string, mime?: string) => void;
  onOpenNesting?: () => void;
  onClose: () => void;
}

const DEFAULT_JS_SNIPPET = `// Desk2D Sandboxed JS Macro Example (FR-045)
// Available: cad.addLine, cad.addCircle, cad.addRect, cad.addPolyline, cad.addText, cad.getEntities, cad.translate, cad.rotate, cad.scale, cad.log
cad.setLayer("0");
const r = 40;
for (let i = 0; i < 6; i++) {
  const a = (i * Math.PI * 2) / 6;
  cad.addCircle(Math.cos(a) * r, Math.sin(a) * r, 4);
}
cad.addCircle(0, 0, r + 15);
cad.log("Generated 6-bolt flange pattern!");
`;

type SymbolBrowserCategory = ExpandedSymbolCategory | 'All' | 'ISOParts';

/**
 * Unified CAD Symbol Library Browser (56 deduplicated built-in symbols + live parametric
 * ISO/DIN M3–M24 fasteners & gears from `standardParts.ts` / `STDPART`) shared across
 * `TOOLPALETTES` / `SYMBOLS` and `V4StudioDialog`.
 * Enforces single-UI consistency, unit-aware scale defaults, WCAG labels, and canvas-first placement.
 */
export const SymbolLibraryBrowser: React.FC<{
  doc: CadDocument;
  onPlaceSymbol: (block: BlockDefinition, displayName: string, scale: number, rotDeg: number) => void;
  onOpenStandardParts?: (kind?: StandardPartKind) => void;
  onSaveFolder?: (folderName: string) => void;
  showPreviewZoomSlider?: boolean;
}> = ({ doc, onPlaceSymbol, onOpenStandardParts, onSaveFolder, showPreviewZoomSlider = false }) => {
  const defaultScale =
    doc.settings.units === 'in'
      ? Number((1 / 25.4).toFixed(4))
      : doc.settings.units === 'ft'
        ? Number((1 / 304.8).toFixed(4))
        : doc.settings.units === 'm'
          ? 0.001
          : doc.settings.units === 'cm'
            ? 0.1
            : 1;
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState<SymbolBrowserCategory>('All');
  const [isoSize, setIsoSize] = useState<MetricSize>('M10');
  const [isoView, setIsoView] = useState<'top' | 'side'>('top');
  const [isoLen, setIsoLen] = useState(30);
  const [scaleText, setScaleText] = useState(String(defaultScale));
  const [rotDeg, setRotDeg] = useState(0);
  const [previewZoom, setPreviewZoom] = useState(0.95);
  const [customFolderName, setCustomFolderName] = useState('My Custom Parts');

  useEffect(() => {
    setScaleText(String(defaultScale));
  }, [defaultScale]);

  const includeIsoParts = cat === 'All' || cat === 'Mechanical' || cat === 'ISOParts';

  const isoSearch = useMemo(
    () =>
      includeIsoParts
        ? searchParametricStandardParts(query, { size: isoSize, view: isoView, lengthMm: isoLen })
        : null,
    [includeIsoParts, query, isoSize, isoView, isoLen],
  );
  const isoItems = isoSearch?.items ?? [];
  const effectiveIsoSize = isoSearch?.effectiveSize ?? isoSize;
  const effectiveIsoView = isoSearch?.effectiveView ?? isoView;
  const hasMetricIsoItems = isoItems.some((item) => item.isMetricFastener);
  const showIsoPartsBar = includeIsoParts && isoItems.length > 0;

  const staticItems = useMemo(
    () => (cat === 'ISOParts' ? [] : searchSymbolLibrary(query, cat, doc.paletteFolders)),
    [query, cat, doc.paletteFolders],
  );

  const totalShown = isoItems.length + staticItems.length;

  const parsedScale = Number(scaleText);
  const safeScale = scaleText.trim() !== '' && Number.isFinite(parsedScale) && parsedScale > 0 ? parsedScale : defaultScale;
  const safeRot = Number.isFinite(rotDeg) ? rotDeg : 0;

  const handleIsoSizeChange = (nextSize: MetricSize) => {
    setIsoSize(nextSize);
    if (isoSearch?.matchedSize) {
      setQuery((prev) =>
        prev
          .split(/\s+/)
          .filter((tok) => tok.toUpperCase() !== isoSearch.matchedSize)
          .join(' '),
      );
    }
  };

  const handleIsoViewChange = (nextView: 'top' | 'side') => {
    setIsoView(nextView);
    if (isoSearch?.matchedView) {
      setQuery((prev) =>
        prev
          .split(/\s+/)
          .filter((tok) => !['top', 'plan', 'side', 'elevation', 'section'].includes(tok.toLowerCase()))
          .join(' '),
      );
    }
  };

  const preferredStdPartKind: StandardPartKind | undefined =
    isoItems.length === 1 ? isoItems[0].kind : undefined;

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <p className="prop-hint" style={{ margin: 0 }}>
        Click <strong>Place on Canvas</strong> on any symbol ({totalShown} shown) to stamp it directly on your drawing with live preview &amp; OSNAP (press <code>R</code> to rotate, <code>Esc</code> when done).
      </p>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          type="search"
          aria-label="Search symbol library"
          data-testid="symbol-search-input"
          style={{ flex: 1, minWidth: 160 }}
          placeholder="Search symbols & ISO parts (door, bolt, m10, nut, washer, sofa, valve, plc, gear...)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="Symbol Category"
          data-testid="symbol-category-select"
          value={cat}
          onChange={(e) => setCat(e.target.value as SymbolBrowserCategory)}
        >
          <option value="All">All Categories</option>
          <option value="Architectural">Architectural</option>
          <option value="Interior">Interior</option>
          <option value="Plumbing">Plumbing</option>
          <option value="Mechanical">Mechanical</option>
          <option value="ISOParts">ISO Fasteners &amp; Gears (M3–M24)</option>
          <option value="Electrical">Electrical</option>
          <option value="HVAC">HVAC</option>
          <option value="Annotation">Annotation</option>
          <option value="Custom">Custom Folders</option>
        </select>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}>
          Scale
          <input
            type="number"
            step="any"
            min={0.0001}
            style={{ width: 66 }}
            value={scaleText}
            onChange={(e) => setScaleText(e.target.value)}
            onBlur={() => {
              const v = Number(scaleText);
              if (!scaleText.trim() || !Number.isFinite(v) || v <= 0) {
                setScaleText(String(defaultScale));
              }
            }}
          />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}>
          Rot (°)
          <input
            type="number"
            step={15}
            style={{ width: 58 }}
            value={rotDeg}
            onChange={(e) => setRotDeg(Number(e.target.value) || 0)}
          />
        </label>
        {showPreviewZoomSlider && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}>
            Zoom
            <input
              type="range"
              aria-label="Symbol preview zoom"
              min={0.8}
              max={1.8}
              step={0.2}
              value={previewZoom}
              onChange={(e) => setPreviewZoom(Number(e.target.value))}
            />
          </label>
        )}
      </div>
      {showIsoPartsBar && (
        <div
          data-testid="symbol-iso-parts-bar"
          style={{
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 10px',
            borderRadius: 6,
            border: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            fontSize: 11.5,
          }}
        >
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <strong>Parametric ISO / DIN Parts (M3–M24)</strong>
            {hasMetricIsoItems && (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  Size
                  <select
                    aria-label="ISO Fastener Size"
                    data-testid="symbol-iso-size-select"
                    value={effectiveIsoSize}
                    onChange={(e) => handleIsoSizeChange(e.target.value as MetricSize)}
                  >
                    {METRIC_SIZES.map((sz) => (
                      <option key={sz} value={sz}>
                        {sz} (s={METRIC_FASTENER_TABLE[sz].s} mm)
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  View
                  <select
                    aria-label="ISO Part View"
                    data-testid="symbol-iso-view-select"
                    value={effectiveIsoView}
                    onChange={(e) => handleIsoViewChange(e.target.value as 'top' | 'side')}
                  >
                    <option value="top">Top / Plan</option>
                    <option value="side">Side Elevation</option>
                  </select>
                </label>
                {effectiveIsoView === 'side' && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    L (mm)
                    <input
                      type="number"
                      aria-label="ISO Fastener Length mm"
                      min={5}
                      max={500}
                      step={5}
                      style={{ width: 58 }}
                      value={isoLen}
                      onChange={(e) => setIsoLen(Math.max(5, Number(e.target.value) || 30))}
                    />
                  </label>
                )}
              </>
            )}
          </div>
          {onOpenStandardParts && (
            <button
              type="button"
              data-testid="symbol-open-stdpart-btn"
              className="mini-btn"
              onClick={() => onOpenStandardParts(preferredStdPartKind)}
            >
              Open ISO Parts (STDPART) ↗
            </button>
          )}
        </div>
      )}
      {onSaveFolder && Object.keys(doc.blocks).length > 0 && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            type="text"
            aria-label="Custom palette folder name"
            style={{ width: 170 }}
            value={customFolderName}
            onChange={(e) => setCustomFolderName(e.target.value)}
            placeholder="Custom folder name"
          />
          <button
            type="button"
            className="mini-btn"
            onClick={() => onSaveFolder(customFolderName.trim() || 'Custom Folder')}
          >
            + Save Drawing Blocks to Folder
          </button>
        </div>
      )}
      {totalShown === 0 ? (
        <div
          data-testid="symbol-empty-state"
          style={{
            padding: '16px 12px',
            borderRadius: 6,
            border: '1px solid var(--border)',
            background: 'var(--bg-panel-alt)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 12,
          }}
        >
          <span>
            No matching symbols{cat !== 'All' ? ` in ${cat === 'ISOParts' ? 'ISO Fasteners & Gears' : cat}` : ''}{query.trim() ? ` for "${query.trim()}"` : ''}.
          </span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {cat !== 'All' && (
              <button type="button" className="mini-btn accent" onClick={() => setCat('All')}>
                Show All Categories
              </button>
            )}
            {query.trim() !== '' && (
              <button type="button" className="mini-btn" onClick={() => setQuery('')}>
                Clear Search
              </button>
            )}
            {onOpenStandardParts && (
              <button type="button" className="mini-btn" onClick={() => onOpenStandardParts()}>
                Open ISO Parts (STDPART) ↗
              </button>
            )}
          </div>
        </div>
      ) : (
        <div
          data-testid="symbol-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(auto-fill, minmax(${Math.round(154 * previewZoom)}px, 1fr))`,
            gap: 8,
            maxHeight: 290,
            overflowY: 'auto',
          }}
        >
          {isoItems.map((item) => (
            <div
              key={item.id}
              className="layer-card"
              style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: 6 }}
            >
              <SymbolSvgPreview block={item.block} height={Math.round(52 * previewZoom)} rotationDeg={safeRot} />
              <strong style={{ fontSize: 11.5 }}>{item.name}</strong>
              <div style={{ fontSize: 10, color: 'var(--text-dim)' }}>{item.subtitle}</div>
              <button
                type="button"
                data-testid={`symbol-place-${item.id}`}
                aria-label={`Place ${item.name} on canvas`}
                className="mini-btn accent"
                onClick={() => {
                  recordRecentSymbolIds([item.block.name]);
                  onPlaceSymbol(item.block, item.name, safeScale, safeRot);
                }}
              >
                Place on Canvas
              </button>
            </div>
          ))}
          {staticItems.map((item) => (
            <div
              key={item.id}
              className="layer-card"
              style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: 6 }}
            >
              <SymbolSvgPreview block={item.block} height={Math.round(52 * previewZoom)} rotationDeg={safeRot} />
              <strong style={{ fontSize: 11.5 }}>{item.name}</strong>
              <div style={{ fontSize: 10, color: 'var(--text-dim)' }}>{item.category}</div>
              <button
                type="button"
                data-testid={`symbol-place-${item.id}`}
                aria-label={`Place ${item.name} on canvas`}
                className="mini-btn accent"
                onClick={() => {
                  recordRecentSymbolIds([item.id]);
                  onPlaceSymbol(item.block, item.name, safeScale, safeRot);
                }}
              >
                Place on Canvas
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const V4StudioDialog: React.FC<V4StudioDialogProps> = ({
  doc,
  selectedIds,
  initialTab = 'cam',
  onApplyDoc,
  onStartPlaceSymbol,
  onOpenStandardParts,
  onZoomExtents,
  onZoomWindow,
  onDownloadText,
  onOpenNesting,
  onClose,
}) => {
  const [tab, setTab] = useState<V4StudioTab>(initialTab);
  const hw = useMemo(() => detectHardwareCapabilities(), []);

  // CAM / Nesting / Joinery state (initialized & synced from document units so inch drawings never get 25.4x mm defaults!)
  const initialCam = useMemo(() => getDefaultCamParamsForUnits(doc.settings.units), []); // eslint-disable-line react-hooks/exhaustive-deps
  const camGcodeUnit: 'mm' | 'in' = doc.settings.units === 'in' ? 'in' : 'mm';
  const docStep = doc.settings.units === 'm' ? 'any' : doc.settings.units === 'ft' ? '0.01' : doc.settings.units === 'in' ? '0.05' : doc.settings.units === 'cm' ? '0.1' : '1';
  const kerfStep = doc.settings.units === 'm' ? 'any' : doc.settings.units === 'ft' ? '0.0001' : doc.settings.units === 'in' ? '0.001' : doc.settings.units === 'cm' ? '0.005' : '0.05';
  const thkStep = doc.settings.units === 'm' ? 'any' : doc.settings.units === 'ft' ? '0.005' : doc.settings.units === 'in' ? '0.025' : doc.settings.units === 'cm' ? '0.05' : '0.5';
  const [sheetW, setSheetW] = useState(initialCam.sheetW);
  const [sheetH, setSheetH] = useState(initialCam.sheetH);
  const [partSpacing, setPartSpacing] = useState(initialCam.partSpacing);
  const [nestCopies, setNestCopies] = useState(1);
  const [autoCloseNest, setAutoCloseNest] = useState(true);
  const autoCloseNestRef = useRef(autoCloseNest);
  autoCloseNestRef.current = autoCloseNest;
  const [kerfW, setKerfW] = useState(initialCam.kerfW);
  const [camToolId, setCamToolId] = useState<string>(CAM_TOOL_LIBRARY[0].id);
  const [camPost, setCamPost] = useState<CamPostProcessor>('grbl');
  const [camComp, setCamComp] = useState<CamCutterComp>('none');
  const [camDrill, setCamDrill] = useState<CamDrillCycle>('none');
  const [camSim, setCamSim] = useState<GcodeSimulationResult | null>(null);
  const [camSimStep, setCamSimStep] = useState(0);
  const [cutDepth, setCutDepth] = useState(initialCam.cutDepth);
  const [stepDown, setStepDown] = useState(initialCam.stepDown);
  const [feedRate, setFeedRate] = useState(initialCam.feedRate);
  const [holdingTabs, setHoldingTabs] = useState(2);
  const [fingerW, setFingerW] = useState(initialCam.fingerW);
  const [fingerH, setFingerH] = useState(initialCam.fingerH);
  const [matThk, setMatThk] = useState(initialCam.matThk);
  const prevDocUnitsRef = useRef(doc.settings.units);
  useEffect(() => {
    if (prevDocUnitsRef.current === doc.settings.units) return;
    prevDocUnitsRef.current = doc.settings.units;
    const next = getDefaultCamParamsForUnits(doc.settings.units);
    setSheetW(next.sheetW);
    setSheetH(next.sheetH);
    setPartSpacing(next.partSpacing);
    setKerfW(next.kerfW);
    setCutDepth(next.cutDepth);
    setStepDown(next.stepDown);
    setFeedRate(next.feedRate);
    setFingerW(next.fingerW);
    setFingerH(next.fingerH);
    setMatThk(next.matThk);
  }, [doc.settings.units]);
  const [keepOrigKerf, setKeepOrigKerf] = useState(false);
  const [camBusy, setCamBusy] = useState(false);
  const [camMsg, setCamMsg] = useState('');
  const mountedRef = useRef(true);
  const liveDocRef = useRef(doc);
  liveDocRef.current = doc;
  const nestJobRef = useRef(0);
  const jsJobRef = useRef(0);
  const nestAbortRef = useRef<AbortController | null>(null);
  const jsAbortRef = useRef<AbortController | null>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    openerRef.current = document.activeElement as HTMLElement | null;
    const card = cardRef.current;
    const getVisibleFocusable = () =>
      card
        ? Array.from(
            card.querySelectorAll<HTMLElement>(
              'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])',
            ),
          ).filter((el) => {
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
          })
        : [];
    if (card) {
      const focusable = getVisibleFocusable();
      const firstPreferred = focusable.find((el) => el.tagName !== 'BUTTON') ?? focusable[0] ?? card;
      firstPreferred.focus();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !card) return;
      const items = getVisibleFocusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    card?.addEventListener('keydown', onKeyDown);
    return () => {
      card?.removeEventListener('keydown', onKeyDown);
      if (openerRef.current && document.contains(openerRef.current)) {
        openerRef.current.focus();
      }
      openerRef.current = null;
      mountedRef.current = false;
      nestJobRef.current++;
      jsJobRef.current++;
      nestAbortRef.current?.abort();
      jsAbortRef.current?.abort();
    };
  }, []);

  // Dynamic Block Authoring state
  const blockNames = Object.keys(doc.blocks);
  const [selBlock, setSelBlock] = useState(blockNames[0] ?? '');
  const [paramName, setParamName] = useState('Width');
  const [paramKind, setParamKind] = useState<'stretch' | 'flip' | 'rotate' | 'visibility'>('stretch');
  const [paramAxis, setParamAxis] = useState<'x' | 'y'>('x');
  const [gripX, setGripX] = useState(20);
  const [gripY, setGripY] = useState(0);
  const [visStatesRaw, setVisStatesRaw] = useState('Default,Compact');
  const [linkTag, setLinkTag] = useState('');

  // Section Styles, .PAT & Stroke Font state
  const [styleName, setStyleName] = useState('Concrete Cut');
  const [styleStroke, setStyleStroke] = useState('#e2e8f0');
  const [styleFill, setStyleFill] = useState('#475569');
  const [styleLw, setStyleLw] = useState(0.35);
  const [patInput, setPatInput] = useState('*MYDIAG, 45-deg custom\n45, 0,0, 0,10');
  const [lffInput, setLffInput] = useState('# LetterSpacing: 2\n[0041]\n0,0;3,9;6,0\n1,3;5,3');
  const [activeStrokeFam, setActiveStrokeFam] = useState<StrokeFontFamily | 'none'>('simplex');
  const [styleMsg, setStyleMsg] = useState('');

  // JS Plugin state
  const [jsCode, setJsCode] = useState(DEFAULT_JS_SNIPPET);
  const [jsBusy, setJsBusy] = useState(false);
  const [jsLogs, setJsLogs] = useState<string[]>([]);
  const [jsError, setJsError] = useState<string | null>(null);

  const nestCandidateIds = useMemo(
    () => (tab === 'cam' ? (selectedIds.size > 0 ? [...selectedIds] : doc.entities.map((e) => e.id)) : []),
    [tab, doc.entities, selectedIds],
  );
  const nestCandidates = useMemo(
    () =>
      tab === 'cam'
        ? analyzeNestCandidates(doc, nestCandidateIds, { excludeNestedOutput: selectedIds.size === 0 })
        : {
            closedIds: [] as string[],
            openIds: [] as string[],
            unsupportedIds: [] as string[],
            skippedLockedOrHidden: 0,
          },
    [tab, doc, nestCandidateIds, selectedIds.size],
  );

  const totalSymbolCount = useMemo(
    () => searchSymbolLibrary('', 'All', doc.paletteFolders).length + PARAMETRIC_STANDARD_PART_COUNT,
    [doc.paletteFolders],
  );

  const activeBlock = selBlock ? doc.blocks[selBlock] : undefined;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        ref={cardRef}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Desk2D Studio"
        tabIndex={-1}
        style={{ width: 780, maxWidth: '94vw', maxHeight: '86vh', overflow: 'auto' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h3 style={{ margin: 0 }}>Desk2D Studio</h3>
            <span style={{ fontSize: 11, opacity: 0.72 }}>
              {hw.hardwareConcurrency} cores · {hw.workerSupported ? 'Web Worker Pool Ready' : 'Main-Thread Fallback'}
            </span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          {(
            [
              ['cam', 'CNC / Laser / Nesting'],
              ['dynblock', 'Dynamic Block Editor'],
              ['styles', 'Section Styles, .PAT & SHX/LFF'],
              ['symbols', `Symbol Library (${totalSymbolCount})`],
              ['js', 'JS Plugin Console'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`mini-btn ${tab === id ? 'accent' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'cam' && (
          <div style={{ display: 'grid', gap: 12 }}>
            {onOpenNesting ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 12px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)' }}>
                <span style={{ fontSize: 12 }}>
                  <strong>2D True-Shape Nesting Studio</strong> — Interactive sheet preview, presets, part quantities, holes, part-in-hole packing &amp; bed-zeroed DXF/G-code export.
                </span>
                <button type="button" data-testid="open-nesting-studio-btn" className="mini-btn accent" onClick={onOpenNesting}>
                  Open Nesting Studio ↗
                </button>
              </div>
            ) : (
              <>
                <div
                  data-testid="nest-candidate-status"
                  style={{
                    fontSize: 12,
                    padding: '6px 10px',
                    borderRadius: 6,
                    border: '1px solid rgba(148,163,184,0.28)',
                    background: 'rgba(15,23,42,0.12)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <span>
                    {nestCandidates.closedIds.length > 0 ? (
                      <>
                        Ready to nest <strong>{nestCandidates.closedIds.length}</strong> closed profile(s)
                        {selectedIds.size > 0 ? ' (from selection)' : ' (all unlocked visible parts)'}
                        {nestCandidates.openIds.length > 0 ? ` · ${nestCandidates.openIds.length} open curve(s) will be skipped` : ''}
                        {nestCandidates.skippedLockedOrHidden > 0 ? ` · ${nestCandidates.skippedLockedOrHidden} locked/hidden skipped` : ''}.
                      </>
                    ) : nestCandidates.openIds.length > 0 ? (
                      <>
                        0 closed profiles found ({nestCandidates.openIds.length} open line/curve entity(s)
                        {nestCandidates.skippedLockedOrHidden > 0 ? `, ${nestCandidates.skippedLockedOrHidden} locked/hidden skipped` : ''}). Join open lines into closed polylines first.
                      </>
                    ) : (
                      <>
                        No unlocked visible closed parts found
                        {nestCandidates.skippedLockedOrHidden > 0 ? ` (${nestCandidates.skippedLockedOrHidden} locked/hidden entity(s) skipped)` : ''} — draw closed polylines, rectangles, or circles before nesting.
                      </>
                    )}
                  </span>
                  {nestCandidates.openIds.length >= 2 && (
                    <button
                      type="button"
                      data-testid="nest-auto-join-btn"
                      className="mini-btn"
                      disabled={camBusy}
                      onClick={() => {
                        const targetIds = new Set(nestCandidates.openIds);
                        const src = doc.entities.filter((e) => targetIds.has(e.id));
                        const { joined, consumedIds } = joinEntities(src, 1e-3, true);
                        const nestableCheck =
                          joined.length > 0
                            ? analyzeNestCandidates(
                                { ...doc, entities: [...doc.entities, ...joined] },
                                joined.map((e) => e.id),
                              )
                            : null;
                        if (joined.length === 0 || !nestableCheck || nestableCheck.closedIds.length === 0) {
                          setCamMsg(
                            'Auto-Join: No nestable closed loop could be formed from touching open endpoints — no entities were replaced. Close any remaining gaps first.',
                          );
                          return;
                        }
                        const nextSel =
                          selectedIds.size > 0
                            ? new Set([
                                ...[...selectedIds].filter((id) => !consumedIds.has(id)),
                                ...joined.map((e) => e.id),
                              ])
                            : undefined;
                        onApplyDoc(
                          (d) => ({
                            ...d,
                            entities: [...d.entities.filter((e) => !consumedIds.has(e.id)), ...joined],
                            ...(d.constraints && d.constraints.length > 0
                              ? { constraints: d.constraints.filter((c) => !c.entityIds.some((id) => consumedIds.has(id))) }
                              : {}),
                          }),
                          `NEST Auto-Join: Joined ${consumedIds.size} open curves into ${joined.length} closed polyline(s).`,
                          nextSel,
                          (applied) => {
                            if (!mountedRef.current) return;
                            setCamMsg(
                              applied
                                ? `Joined ${consumedIds.size} open curves into ${joined.length} closed polyline(s) ready to nest.`
                                : 'Auto-Join blocked (active TRACE protection or document unchanged).',
                            );
                          },
                        );
                      }}
                    >
                      Auto-Join Open Lines ({nestCandidates.openIds.length})
                    </button>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                  <label>Sheet Width ({doc.settings.units})<input type="number" step={docStep} value={sheetW} onChange={(e) => setSheetW(Number(e.target.value))} /></label>
                  <label>Sheet Height ({doc.settings.units})<input type="number" step={docStep} value={sheetH} onChange={(e) => setSheetH(Number(e.target.value))} /></label>
                  <label>Part Spacing ({doc.settings.units})<input type="number" step={thkStep} value={partSpacing} onChange={(e) => setPartSpacing(Number(e.target.value))} /></label>
                  <label>Copies / Part<input data-testid="nest-copies-input" type="number" min={1} max={50} step={1} value={nestCopies} onChange={(e) => setNestCopies(Math.max(1, Math.min(50, Math.floor(Number(e.target.value) || 1))))} /></label>
                </div>
              </>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {!onOpenNesting && (
                <>
              <button
                type="button"
                data-testid="nest-run-btn"
                className="mini-btn accent"
                disabled={camBusy}
                onClick={() => {
                  const ids = nestCandidates.closedIds;
                  const silentZeroMutant =
                    typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' &&
                    __FREE2DCAD_MUTANT_HARNESS__ &&
                    isMutantActive('M17_NEST_SILENT_ZERO');
                  if (ids.length === 0 && !silentZeroMutant) {
                    setCamMsg(
                      nestCandidates.openIds.length >= 2
                        ? `Cannot nest: 0 closed profiles found (${nestCandidates.openIds.length} open curves). Click "Auto-Join Open Lines" above or draw closed rectangles/circles first.`
                        : 'Cannot nest: 0 closed profiles found. Draw at least one closed polyline, rectangle, or circle first.',
                    );
                    return;
                  }
                  if (ids.length === 0 && silentZeroMutant) {
                    setCamMsg('Packed 0 parts on 0 sheet(s) — 0% utilization.');
                    onClose();
                    return;
                  }
                  const copies = Math.max(1, Math.min(50, Math.floor(Number.isFinite(nestCopies) ? nestCopies : 1)));
                  const quantities: Record<string, number> = {};
                  for (const id of ids) quantities[id] = copies;
                  const safeSheetW = Number.isFinite(sheetW) && sheetW > 0 ? sheetW : initialCam.sheetW;
                  const safeSheetH = Number.isFinite(sheetH) && sheetH > 0 ? sheetH : initialCam.sheetH;
                  const safeSpacing = Number.isFinite(partSpacing) && partSpacing >= 0 ? partSpacing : initialCam.partSpacing;
                  // Place nested sheets cleanly to the right of existing drawing geometry so they never collide with source parts!
                  let maxX = -Infinity;
                  let minY = Infinity;
                  for (const e of doc.entities) {
                    const bb = entityBBox(e, doc);
                    if (!isBBoxValid(bb)) continue;
                    if (bb.maxX > maxX) maxX = bb.maxX;
                    if (bb.minY < minY) minY = bb.minY;
                  }
                  const gapOffset = Math.max(safeSpacing * 4, safeSheetW * 0.12);
                  const originOffset = Number.isFinite(maxX)
                    ? pt(Math.ceil(maxX + gapOffset), Number.isFinite(minY) ? Math.floor(minY) : 0)
                    : pt(0, 0);
                  const nestOpts = {
                    sheetWidth: safeSheetW,
                    sheetHeight: safeSheetH,
                    spacing: safeSpacing,
                    quantities,
                    originOffset,
                  };
                  const jobId = ++nestJobRef.current;
                  const origDocId = doc.id;
                  const origUnits = doc.settings.units;
                  const snapById = new Map(doc.entities.filter((e) => ids.includes(e.id)).map((e) => [e.id, JSON.stringify(e)]));
                  nestAbortRef.current?.abort();
                  const ctrl = new AbortController();
                  nestAbortRef.current = ctrl;
                  setCamBusy(true);
                  setCamMsg('Running 2D true-shape nesting in background worker...');
                  void dispatchWorkerOrFallback(
                    { kind: 'nest', doc, entityIds: ids, options: nestOpts },
                    () => nestParts2D(doc, ids, nestOpts),
                    { timeoutMs: 15000, signal: ctrl.signal },
                  )
                    .then(({ result: res, usedWorker }) => {
                      if (!mountedRef.current || nestJobRef.current !== jobId) return;
                      if (res.placedCount === 0 || res.unplacedIds.length > 0) {
                        setCamMsg(
                          res.unplacedIds.length > 0
                            ? `Nesting stopped: ${res.unplacedIds.length} part(s) exceeded sheet size (${safeSheetW}×${safeSheetH} ${doc.settings.units}) — no partial sheet was added so retry will not duplicate parts. Increase Sheet Width/Height or reduce Part Spacing, then retry.`
                            : 'Nesting produced 0 placed parts. Ensure selected profiles are closed and fit within the sheet.',
                        );
                        return;
                      }
                      const delta = res.addedEntities ?? [];
                      const curLive = liveDocRef.current;
                      const hasConflict = (d: CadDocument): boolean => {
                        if (d.id !== origDocId || d.settings.units !== origUnits) return true;
                        for (const [sid, snapJson] of snapById) {
                          const liveEnt = d.entities.find((e) => e.id === sid);
                          if (!liveEnt || JSON.stringify(liveEnt) !== snapJson) return true;
                        }
                        return false;
                      };
                      if (hasConflict(curLive)) {
                        setCamMsg('Nesting discarded: drawing units or source parts changed while worker was running.');
                        return;
                      }
                      const placedIds = new Set(res.placements.map((p) => p.placedEntityId));
                      onApplyDoc(
                        (d) => {
                          if (hasConflict(d)) return d;
                          const existingIds = new Set(d.entities.map((e) => e.id));
                          const fresh = delta.filter((e) => !existingIds.has(e.id));
                          return { ...d, entities: [...d.entities, ...fresh], modifiedAt: new Date().toISOString() };
                        },
                        `NEST${usedWorker ? ' (Worker)' : ''}: Packed ${res.placedCount} part(s) on ${res.sheetsUsed} sheet(s) (${res.utilizationPct}% utilization).`,
                        placedIds,
                        (applied) => {
                          if (!mountedRef.current || nestJobRef.current !== jobId) return;
                          if (!applied) {
                            setCamMsg('Nesting discarded: drawing units or source parts changed while worker was running.');
                            return;
                          }
                          setCamMsg(
                            `Packed ${res.placedCount} parts on ${res.sheetsUsed} sheet(s) — ${res.utilizationPct}% utilization.`,
                          );
                          // Zoom directly to the generated nested sheet bounding box (not the entire drawing!)
                          if (autoCloseNestRef.current) {
                            let nMinX = Infinity, nMinY = Infinity, nMaxX = -Infinity, nMaxY = -Infinity;
                            for (const ent of delta) {
                              const bb = entityBBox(ent, curLive);
                              if (!isBBoxValid(bb)) continue;
                              if (bb.minX < nMinX) nMinX = bb.minX;
                              if (bb.minY < nMinY) nMinY = bb.minY;
                              if (bb.maxX > nMaxX) nMaxX = bb.maxX;
                              if (bb.maxY > nMaxY) nMaxY = bb.maxY;
                            }
                            if (onZoomWindow && Number.isFinite(nMinX) && nMaxX > nMinX && nMaxY > nMinY) {
                              const padX = (nMaxX - nMinX) * 0.12;
                              const padY = (nMaxY - nMinY) * 0.12;
                              onZoomWindow(pt(nMinX - padX, nMinY - padY), pt(nMaxX + padX, nMaxY + padY));
                            } else {
                              onZoomExtents?.();
                            }
                            onClose();
                          }
                        },
                      );
                    })
                    .catch((err: unknown) => {
                      if (!mountedRef.current || nestJobRef.current !== jobId) return;
                      setCamMsg(`Nesting error: ${err instanceof Error ? err.message : String(err)}`);
                    })
                    .finally(() => {
                      if (mountedRef.current && nestJobRef.current === jobId) setCamBusy(false);
                    });
                }}
              >
                {camBusy ? 'Nesting...' : 'Run 2D True-Shape Nesting (Worker)'}
              </button>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                <input type="checkbox" checked={autoCloseNest} onChange={(e) => setAutoCloseNest(e.target.checked)} />
                Close & Zoom to Result
              </label>
                </>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                Kerf ({doc.settings.units}): <input type="number" step={kerfStep} style={{ width: 72 }} value={kerfW} onChange={(e) => setKerfW(Number(e.target.value))} />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                <input type="checkbox" checked={keepOrigKerf} onChange={(e) => setKeepOrigKerf(e.target.checked)} />
                Keep originals
              </label>
              <button
                type="button"
                className="mini-btn"
                disabled={camBusy}
                onClick={() => {
                  const ids = selectedIds.size > 0 ? [...selectedIds] : doc.entities.map((e) => e.id);
                  // Compute ONCE and commit the EXACT createdEntities so nextSelection matches committed IDs 100%!
                  const res = applyKerfCompensation(doc, ids, { kerfWidth: kerfW, keepOriginal: keepOrigKerf });
                  const repSet = new Set(res.replacedIds);
                  const createdEnts = res.createdEntities;
                  if (createdEnts.length > 0) {
                    onApplyDoc(
                      (d) => {
                        const kept = keepOrigKerf ? d.entities : d.entities.filter((e) => !repSet.has(e.id));
                        return { ...d, entities: [...kept, ...createdEnts], modifiedAt: new Date().toISOString() };
                      },
                      `KERFCOMP: ${res.outerCompensated} outer + ${res.innerCompensated} inner contours offset by ±${(kerfW / 2).toFixed(3)} ${doc.settings.units}.`,
                      new Set(res.createdIds),
                      (applied) => {
                        if (!mountedRef.current) return;
                        setCamMsg(
                          applied
                            ? `Kerf compensated ${res.outerCompensated} outer & ${res.innerCompensated} inner contours${
                                res.collapsedIds.length > 0 ? ` (${res.collapsedIds.length} collapsed hole(s) skipped)` : ''
                              }${keepOrigKerf ? ' (new toolpaths selected for G-code export)' : ' (originals replaced)'}.`
                            : 'Kerf offset blocked (active TRACE protection or document unchanged).',
                        );
                      },
                    );
                  } else {
                    setCamMsg(
                      `No contours offset (${res.collapsedIds.length > 0 ? `${res.collapsedIds.length} collapsed hole(s) skipped` : 'select closed polylines/circles first'}).`,
                    );
                  }
                }}
              >
                Apply Kerf Offset
              </button>
            </div>

            <hr style={{ opacity: 0.2 }} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              <label>Panel W ({doc.settings.units})<input type="number" step={docStep} value={fingerW} onChange={(e) => setFingerW(Number(e.target.value))} /></label>
              <label>Panel H ({doc.settings.units})<input type="number" step={docStep} value={fingerH} onChange={(e) => setFingerH(Number(e.target.value))} /></label>
              <label>Material Thk ({doc.settings.units})<input type="number" step={thkStep} value={matThk} onChange={(e) => setMatThk(Number(e.target.value))} /></label>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="mini-btn"
                disabled={camBusy}
                onClick={() => {
                  const panel = generateFingerJointPanel(fingerW, fingerH, matThk, 7, kerfW, doc, pt(0, 0));
                  onApplyDoc(
                    (d) => ({ ...d, entities: [...d.entities, panel] }),
                    `FINGERJOINT: Generated ${fingerW}×${fingerH} ${doc.settings.units} panel (thk ${matThk} ${doc.settings.units}).`,
                    new Set([panel.id]),
                    (applied) => {
                      if (!mountedRef.current) return;
                      setCamMsg(
                        applied
                          ? `Inserted parametric finger-joint panel (${fingerW}×${fingerH} ${doc.settings.units}).`
                          : 'Finger-joint panel blocked (active TRACE protection or document unchanged).',
                      );
                    },
                  );
                }}
              >
                Insert Finger-Joint Panel
              </button>
              <button
                type="button"
                className="mini-btn"
                disabled={camBusy}
                onClick={() => {
                  const defaultTabW = Math.max(matThk * 3, fingerW * 0.12);
                  const pair = generateTabAndSlotPair(fingerW, matThk, defaultTabW, 3, kerfW, doc, pt(0, 0));
                  if (!pair.feasible) {
                    setCamMsg(pair.error ?? 'Tab-and-slot geometry is infeasible for these dimensions.');
                    return;
                  }
                  onApplyDoc(
                    (d) => ({ ...d, entities: [...d.entities, pair.tabEdge, ...pair.slots] }),
                    `TABSLOT: Inserted tab edge + ${pair.slots.length} interlocking slots.`,
                    undefined,
                    (applied) => {
                      if (!mountedRef.current) return;
                      setCamMsg(
                        applied
                          ? `Inserted interlocking tab-and-slot pair (${pair.slots.length} slot(s)).`
                          : 'Tab-and-slot insertion blocked (active TRACE protection or document unchanged).',
                      );
                    },
                  );
                }}
              >
                Insert Tab-and-Slot Pair
              </button>
              <button
                type="button"
                className="mini-btn"
                disabled={camBusy}
                onClick={() => {
                  const rep = generateElectricalCrossRefReport(doc);
                  onDownloadText(`${doc.name.replace(/\W+/g, '_')}_wire_xref.csv`, rep.csv, 'text/csv');
                  setCamMsg(`Exported electrical wire cross-reference CSV (${rep.wires.length} net(s)).`);
                }}
              >
                Export Electrical Wire CSV
              </button>
            </div>

            <hr style={{ opacity: 0.2 }} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
              <label>
                Tool Library
                <select
                  value={camToolId}
                  onChange={(e) => {
                    setCamToolId(e.target.value);
                    const tool = CAM_TOOL_LIBRARY.find((t) => t.id === e.target.value);
                    if (tool) {
                      const k = camGcodeUnit === 'in' ? 1 / 25.4 : 1;
                      setStepDown(Number((tool.stepDownMm * k).toFixed(3)));
                      setFeedRate(Math.round(tool.feedRateMmMin * k));
                    }
                  }}
                >
                  {CAM_TOOL_LIBRARY.map((t) => (
                    <option key={t.id} value={t.id}>T{t.toolNumber}: {t.name}</option>
                  ))}
                </select>
              </label>
              <label>
                Post-Processor
                <select value={camPost} onChange={(e) => setCamPost(e.target.value as CamPostProcessor)}>
                  <option value="grbl">GRBL (ISO)</option>
                  <option value="linuxcnc">LinuxCNC</option>
                  <option value="mach3">Mach3 / Mach4</option>
                  <option value="fanuc">Fanuc (O-prog)</option>
                  <option value="marlin">Marlin CNC</option>
                </select>
              </label>
              <label>
                Radius Comp
                <select value={camComp} onChange={(e) => setCamComp(e.target.value as CamCutterComp)}>
                  <option value="none">None (Centerline)</option>
                  <option value="G41">G41 (Left)</option>
                  <option value="G42">G42 (Right)</option>
                </select>
              </label>
              <label>
                Drill Cycle
                <select value={camDrill} onChange={(e) => setCamDrill(e.target.value as CamDrillCycle)}>
                  <option value="none">None</option>
                  <option value="G81">G81 (Standard Drill)</option>
                  <option value="G83">G83 (Peck Drill)</option>
                </select>
              </label>
              <label>Cut Depth ({camGcodeUnit})<input type="number" step={camGcodeUnit === 'in' ? '0.025' : '0.5'} value={cutDepth} onChange={(e) => setCutDepth(Number(e.target.value))} /></label>
              <label>Step Down ({camGcodeUnit})<input type="number" step={camGcodeUnit === 'in' ? '0.01' : '0.25'} value={stepDown} onChange={(e) => setStepDown(Number(e.target.value))} /></label>
              <label>Feed Rate ({camGcodeUnit}/min)<input type="number" step={camGcodeUnit === 'in' ? '5' : '50'} value={feedRate} onChange={(e) => setFeedRate(Number(e.target.value))} /></label>
              <label>Holding Tabs (0 = off)<input type="number" min={0} max={16} step={1} value={holdingTabs} onChange={(e) => setHoldingTabs(Math.min(16, Math.max(0, Math.floor(Number(e.target.value) || 0))))} /></label>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mini-btn"
                disabled={camBusy}
                onClick={() => {
                  const ids = selectedIds.size > 0 ? [...selectedIds] : undefined;
                  const tool = CAM_TOOL_LIBRARY.find((t) => t.id === camToolId);
                  const res = exportDocumentToGcode(doc, ids, {
                    cutDepth,
                    stepDown,
                    feedRate,
                    holdingTabs,
                    units: camGcodeUnit,
                    postProcessor: camPost,
                    toolNumber: tool?.toolNumber ?? 1,
                    toolDiameter: tool ? (camGcodeUnit === 'in' ? tool.diameterMm / 25.4 : tool.diameterMm) : undefined,
                    spindleRpm: tool?.spindleRpm ?? 12000,
                    cutterComp: camComp,
                    drillCycle: camDrill,
                  });
                  if (res.error) {
                    setCamSim(null);
                    setCamMsg(`Simulation blocked: ${res.error}`);
                    return;
                  }
                  const sim = simulateGcodeToolpath(res.gcode);
                  setCamSim(sim);
                  setCamSimStep(sim.segments.length);
                  setCamMsg(
                    `Simulated [${camPost.toUpperCase()}]: ${sim.segments.length} moves, cut ${sim.totalCutDistance.toFixed(1)} ${sim.units}, rapid ${sim.totalRapidDistance.toFixed(1)} ${sim.units}, drills=${sim.drillCount}, est. ${sim.estimatedTimeSec.toFixed(1)}s.`,
                  );
                }}
              >
                Simulate 2D Toolpath
              </button>
              <button
                type="button"
                className="mini-btn accent"
                disabled={camBusy}
                onClick={() => {
                  const ids = selectedIds.size > 0 ? [...selectedIds] : undefined;
                  const tool = CAM_TOOL_LIBRARY.find((t) => t.id === camToolId);
                  const res = exportDocumentToGcode(doc, ids, {
                    cutDepth,
                    stepDown,
                    feedRate,
                    holdingTabs,
                    units: camGcodeUnit,
                    postProcessor: camPost,
                    toolNumber: tool?.toolNumber ?? 1,
                    toolDiameter: tool ? (camGcodeUnit === 'in' ? tool.diameterMm / 25.4 : tool.diameterMm) : undefined,
                    spindleRpm: tool?.spindleRpm ?? 12000,
                    cutterComp: camComp,
                    drillCycle: camDrill,
                  });
                  if (res.error) {
                    setCamMsg(`G-code export blocked: ${res.error}`);
                    return;
                  }
                  onDownloadText(`${doc.name.replace(/\W+/g, '_')}.nc`, res.gcode, 'text/plain');
                  setCamMsg(
                    `Exported ${camPost.toUpperCase()} G-code (${res.pathCount} paths, ${res.passCount} passes${
                      res.skippedCount > 0 ? `, ${res.skippedCount} non-cut entity/entities skipped` : ''
                    }).`,
                  );
                }}
              >
                Export 2D CAM G-Code (.nc)
              </button>
            </div>
            {camSim && camSim.segments.length > 0 && (() => {
              const spanX = Math.max(1e-3, camSim.bbox.maxX - camSim.bbox.minX);
              const spanY = Math.max(1e-3, camSim.bbox.maxY - camSim.bbox.minY);
              const span = Math.max(spanX, spanY);
              const pad = span * 0.08;
              const sw = span * 0.008;
              return (
                <div style={{ border: '1px solid var(--border-bright)', borderRadius: 6, padding: 8, background: 'var(--bg-elevated)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, marginBottom: 4 }}>
                    <span>2D Toolpath Preview (step {camSimStep}/{camSim.segments.length}) — Cyan: Cut · Amber: Rapid · Green: Drill</span>
                    <input
                      type="range"
                      aria-label="Simulation step"
                      min={1}
                      max={camSim.segments.length}
                      value={Math.min(camSimStep, camSim.segments.length)}
                      onChange={(e) => setCamSimStep(Number(e.target.value))}
                      style={{ width: 150 }}
                    />
                  </div>
                  <svg
                    viewBox={`${camSim.bbox.minX - pad} ${-camSim.bbox.maxY - pad} ${spanX + pad * 2} ${spanY + pad * 2}`}
                    style={{ width: '100%', height: 140, background: 'var(--bg-canvas)', borderRadius: 4, border: '1px solid var(--border)' }}
                  >
                    {camSim.segments.slice(0, camSimStep).map((seg, idx) => {
                      if (seg.kind === 'drill') {
                        return <circle key={idx} cx={seg.to.x} cy={-seg.to.y} r={sw * 2.5} fill="#22c55e" />;
                      }
                      return (
                        <line
                          key={idx}
                          x1={seg.from.x}
                          y1={-seg.from.y}
                          x2={seg.to.x}
                          y2={-seg.to.y}
                          stroke={seg.kind === 'rapid' ? '#f59e0b' : '#38bdf8'}
                          strokeWidth={sw}
                          strokeDasharray={seg.kind === 'rapid' ? `${sw * 3} ${sw * 2}` : undefined}
                        />
                      );
                    })}
                  </svg>
                </div>
              );
            })()}
            {camMsg && <div role="status" aria-live="polite" style={{ fontSize: 12, color: 'var(--accent)' }}>{camMsg}</div>}
          </div>
        )}

        {tab === 'dynblock' && (
          <div style={{ display: 'grid', gap: 10 }}>
            {blockNames.length === 0 ? (
              <p style={{ opacity: 0.75 }}>No block definitions in this drawing yet. Create a block with BLOCK (B) or insert a symbol first.</p>
            ) : (
              <>
                <label>
                  Block Definition:
                  <select value={selBlock} onChange={(e) => setSelBlock(e.target.value)}>
                    {blockNames.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </label>
                {activeBlock && (
                  <>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(activeBlock.autoWipeout)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          onApplyDoc(
                            (d) => {
                              const cur = d.blocks[selBlock];
                              if (!cur) return d;
                              return { ...d, blocks: { ...d.blocks, [selBlock]: { ...cur, autoWipeout: checked } } };
                            },
                            `DYNBLOCKEDITOR: Auto-Wipeout ${checked ? 'enabled' : 'disabled'} for "${selBlock}".`,
                          );
                        }}
                      />
                      Auto-Wipeout background mask behind block (FR-026)
                    </label>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 8 }}>
                      <input value={paramName} onChange={(e) => setParamName(e.target.value)} placeholder="Parameter name" />
                      <select value={paramKind} onChange={(e) => setParamKind(e.target.value as 'stretch' | 'flip' | 'rotate' | 'visibility')}>
                        <option value="stretch">Stretch Grip</option>
                        <option value="flip">Flip Grip</option>
                        <option value="rotate">Rotate Grip</option>
                        <option value="visibility">Visibility State</option>
                      </select>
                      <select value={paramAxis} onChange={(e) => setParamAxis(e.target.value as 'x' | 'y')}>
                        <option value="x">X Axis</option>
                        <option value="y">Y Axis</option>
                      </select>
                      <input value={linkTag} onChange={(e) => setLinkTag(e.target.value)} placeholder="Linked Attr Tag (opt)" />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 2fr', gap: 8 }}>
                      <label>Grip X<input type="number" value={gripX} onChange={(e) => setGripX(Number(e.target.value))} /></label>
                      <label>Grip Y<input type="number" value={gripY} onChange={(e) => setGripY(Number(e.target.value))} /></label>
                      {paramKind === 'visibility' && (
                        <label>
                          States (comma-separated)
                          <input value={visStatesRaw} onChange={(e) => setVisStatesRaw(e.target.value)} />
                        </label>
                      )}
                    </div>
                    <button
                      type="button"
                      className="mini-btn accent"
                      onClick={() => {
                        const states =
                          paramKind === 'visibility'
                            ? Object.fromEntries(
                                visStatesRaw
                                  .split(',')
                                  .map((s) => s.trim())
                                  .filter(Boolean)
                                  .map((s, idx) => [
                                    s,
                                    activeBlock.entities.map((_, ei) => ei).filter((ei) => idx === 0 || ei % 2 === 0),
                                  ]),
                              )
                            : undefined;
                        onApplyDoc(
                          (d) =>
                            addDynamicBlockParam(
                              d,
                              selBlock,
                              {
                                name: paramName,
                                kind: paramKind,
                                axis: paramAxis,
                                position: pt(gripX, gripY),
                                ...(states ? { states } : {}),
                              },
                              linkTag.trim()
                                ? {
                                    tag: linkTag.trim().toUpperCase(),
                                    prop:
                                      paramKind === 'rotate'
                                        ? 'extraRotation'
                                        : paramKind === 'visibility'
                                          ? 'visibilityState'
                                          : paramAxis === 'y'
                                            ? 'stretchY'
                                            : 'stretchX',
                                  }
                                : undefined,
                            ),
                          `DYNBLOCKEDITOR: Added ${paramKind} parameter "${paramName}" to "${selBlock}".`,
                        );
                      }}
                    >
                      + Add Dynamic Parameter
                    </button>
                    <div style={{ fontSize: 12, opacity: 0.8 }}>
                      Existing parameters: {(activeBlock.dynamicParams ?? []).map((p) => `${p.name} (${p.kind} @ ${p.position.x},${p.position.y})`).join(', ') || 'None'}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {tab === 'styles' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr auto', gap: 8, alignItems: 'end' }}>
              <label>Section Style Name<input value={styleName} onChange={(e) => setStyleName(e.target.value)} /></label>
              <label>Stroke<input type="color" value={styleStroke} onChange={(e) => setStyleStroke(e.target.value)} /></label>
              <label>Fill<input type="color" value={styleFill} onChange={(e) => setStyleFill(e.target.value)} /></label>
              <label>LW (mm)<input type="number" step="0.05" value={styleLw} onChange={(e) => setStyleLw(Number(e.target.value))} /></label>
              <button
                type="button"
                className="mini-btn accent"
                onClick={() => {
                  const st: SectionStyle = { id: createId('sec'), name: styleName, strokeColor: styleStroke, lineweight: styleLw, fillColor: styleFill, fillOpacity: 0.3 };
                  onApplyDoc(
                    (d) => ({ ...d, sectionStyles: [...(d.sectionStyles ?? []), st] }),
                    `SECTIONSTYLE: Added "${styleName}".`,
                    undefined,
                    (applied) => {
                      if (!mountedRef.current) return;
                      setStyleMsg(applied ? `Added section style "${styleName}".` : 'Could not add section style (blocked or unchanged).');
                    },
                  );
                }}
              >
                + Save Style
              </button>
            </div>
            {(doc.sectionStyles ?? []).length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: 12, opacity: 0.75 }}>Assign to selection ({selectedIds.size}):</span>
                {(doc.sectionStyles ?? []).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    className="mini-btn"
                    disabled={selectedIds.size === 0}
                    onClick={() => {
                      const sel = new Set(selectedIds);
                      onApplyDoc(
                        (d) => ({
                          ...d,
                          entities: d.entities.map((e) => (sel.has(e.id) ? { ...e, sectionStyleId: st.id } : e)),
                        }),
                        `SECTIONSTYLE: Assigned "${st.name}" to ${sel.size} object(s).`,
                        undefined,
                        (applied) => {
                          if (!mountedRef.current) return;
                          setStyleMsg(
                            applied
                              ? `Assigned "${st.name}" to ${sel.size} object(s).`
                              : 'Section style assignment blocked (active TRACE protection or document unchanged).',
                          );
                        },
                      );
                    }}
                  >
                    <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: st.strokeColor, marginRight: 4 }} />
                    {st.name}
                  </button>
                ))}
              </div>
            )}

            <hr style={{ opacity: 0.2 }} />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <label style={{ fontSize: 12 }}>
                Active TextStyle Stroke Font (FR-023):{' '}
                <select
                  value={activeStrokeFam}
                  onChange={(e) => setActiveStrokeFam(e.target.value as StrokeFontFamily | 'none')}
                >
                  <option value="none">None (TrueType/Sans)</option>
                  <option value="simplex">Simplex (SHX)</option>
                  <option value="romans">RomanS (Serif SHX)</option>
                  <option value="iso">ISO (Italic SHX)</option>
                  <option value="gothic">Gothic (Bold Stroke)</option>
                </select>
              </label>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const fam = activeStrokeFam;
                  onApplyDoc(
                    (d) => {
                      const styleNameCur = d.currentTextStyle || 'Standard';
                      const existing = d.textStyles ?? [];
                      const found = existing.some((s) => s.name.toLowerCase() === styleNameCur.toLowerCase());
                      const nextStyles = found
                        ? existing.map((s) => (s.name.toLowerCase() === styleNameCur.toLowerCase() ? { ...s, strokeFont: fam } : s))
                        : [...existing, { name: styleNameCur, fontFamily: 'sans' as const, height: d.settings.textHeight, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false, strokeFont: fam }];
                      return { ...d, textStyles: nextStyles };
                    },
                    `STROKEFONT: Set active text style strokeFont="${fam}".`,
                    undefined,
                    (applied) => {
                      if (!mountedRef.current) return;
                      setStyleMsg(applied ? `Updated active text style strokeFont to "${fam}".` : 'Could not update text style (blocked or unchanged).');
                    },
                  );
                }}
              >
                Apply to Active Text Style
              </button>
            </div>

            <label>
              Import Custom `.PAT` Hatch Pattern:
              <textarea rows={3} value={patInput} onChange={(e) => setPatInput(e.target.value)} style={{ width: '100%', fontFamily: 'monospace' }} />
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const parsed = parsePatFile(patInput);
                  if (parsed.length === 0) {
                    setStyleMsg('No valid *PATTERN definitions found in .PAT text.');
                    return;
                  }
                  const existingCount = doc.customHatchPatterns?.length ?? 0;
                  const available = Math.max(0, 256 - existingCount);
                  if (available === 0) {
                    setStyleMsg('Custom .PAT pattern limit reached (max 256 patterns per document).');
                    return;
                  }
                  const toAdd = parsed.slice(0, available);
                  onApplyDoc(
                    (d) => ({ ...d, customHatchPatterns: [...(d.customHatchPatterns ?? []), ...toAdd].slice(0, 256) }),
                    `SECTIONSTYLE: Imported ${toAdd.length} custom .PAT hatch pattern(s).`,
                    undefined,
                    (applied) => {
                      if (!mountedRef.current) return;
                      setStyleMsg(applied ? `Imported ${toAdd.map((p) => p.name).join(', ')}.` : 'Could not import .PAT pattern(s) (blocked or unchanged).');
                    },
                  );
                }}
              >
                Import .PAT Pattern(s)
              </button>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const parsedFont = parseLffFont(lffInput, 'custom_lff');
                  const glyphCount = Object.keys(parsedFont.glyphs).length;
                  setStyleMsg(`Validated .LFF stroke font: ${glyphCount} glyph(s) parsed cleanly (letterSpacing=${parsedFont.letterSpacing.toFixed(2)}).`);
                }}
              >
                Validate .LFF Stroke Font
              </button>
            </div>
            <textarea rows={3} value={lffInput} onChange={(e) => setLffInput(e.target.value)} style={{ width: '100%', fontFamily: 'monospace', fontSize: 11 }} />
            {styleMsg && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{styleMsg}</div>}
          </div>
        )}

        {tab === 'symbols' && (
          <SymbolLibraryBrowser
            doc={doc}
            showPreviewZoomSlider
            onOpenStandardParts={onOpenStandardParts}
            onSaveFolder={(name) => {
              onApplyDoc(
                (d) => ({
                  ...d,
                  paletteFolders: [
                    ...(d.paletteFolders ?? []),
                    { id: createId('pal'), name, blocks: structuredClone(d.blocks) },
                  ],
                }),
                `SYMBOLS: Saved ${Object.keys(doc.blocks).length} drawing block(s) into custom palette folder "${name}".`,
              );
            }}
            onPlaceSymbol={(block, displayName, scale, rotDeg) => {
              if (onStartPlaceSymbol) {
                onStartPlaceSymbol(block, displayName, scale, rotDeg);
                onClose();
              }
            }}
          />
        )}

        {tab === 'js' && (
          <div style={{ display: 'grid', gap: 8 }}>
            <textarea
              rows={10}
              value={jsCode}
              onChange={(e) => setJsCode(e.target.value)}
              style={{ width: '100%', fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12 }}
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mini-btn accent"
                disabled={jsBusy || !hw.workerSupported}
                title={hw.workerSupported ? undefined : 'Sandboxed JS plugins require Web Worker isolation (unavailable in this browser).'}
                onClick={() => {
                  const jobId = ++jsJobRef.current;
                  const snapDoc = doc;
                  const codeSnap = jsCode;
                  jsAbortRef.current?.abort();
                  const ctrl = new AbortController();
                  jsAbortRef.current = ctrl;
                  setJsBusy(true);
                  setJsError(null);
                  void dispatchWorkerOrFallback(
                    { kind: 'plugin', doc: snapDoc, sourceCode: codeSnap },
                    () => runSandboxedJsPlugin(codeSnap, snapDoc),
                    { timeoutMs: 10000, signal: ctrl.signal, dedicatedWorker: true, allowFallbackOnError: false },
                  )
                    .then(({ result: res, usedWorker }) => {
                      if (!mountedRef.current || jsJobRef.current !== jobId) return;
                      setJsLogs(res.logs);
                      if (!res.ok) {
                        setJsError(res.error ?? 'Plugin error');
                      } else {
                        const check = tryApplyJsPluginDelta(liveDocRef.current, res, snapDoc);
                        if (!check.applied) {
                          setJsError(check.conflictReason ?? 'Plugin result discarded due to concurrent drawing edits.');
                        } else {
                          onApplyDoc(
                            (d) => applyJsPluginDelta(d, res, snapDoc),
                            `JSRUN${usedWorker ? ' (Worker)' : ''}: Executed sandboxed JS plugin (${res.addedEntities?.length ?? res.createdIds.length} objects created, ${res.stepsExecuted} steps).`,
                            undefined,
                            (applied) => {
                              if (!mountedRef.current || jsJobRef.current !== jobId) return;
                              setJsError(
                                applied
                                  ? null
                                  : 'Plugin result discarded: drawing changed while plugin was running.',
                              );
                            },
                          );
                        }
                      }
                    })
                    .catch((err: unknown) => {
                      if (!mountedRef.current || jsJobRef.current !== jobId) return;
                      setJsError(err instanceof Error ? err.message : String(err));
                    })
                    .finally(() => {
                      if (mountedRef.current && jsJobRef.current === jobId) setJsBusy(false);
                    });
                }}
              >
                {!hw.workerSupported
                  ? 'JS Plugins Require Web Worker (Unavailable)'
                  : jsBusy
                    ? 'Running Plugin in Worker...'
                    : 'Run Sandboxed JS Plugin (Worker / CSP-Safe)'}
              </button>
              {jsBusy && (
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => {
                    jsJobRef.current++;
                    jsAbortRef.current?.abort();
                    setJsBusy(false);
                    setJsError('Plugin execution cancelled by user.');
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
            {jsError && <div style={{ color: 'var(--red)', fontSize: 12 }}>{jsError}</div>}
            {jsLogs.length > 0 && (
              <pre style={{ background: 'rgba(0,0,0,0.25)', padding: 8, fontSize: 11, margin: 0 }}>
                {jsLogs.join('\n')}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
