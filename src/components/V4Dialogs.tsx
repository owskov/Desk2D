import React, { useEffect, useMemo, useRef, useState } from 'react';
import { parsePatFile, Point2D, pt } from '@geom/index';
import {
  addDynamicBlockParam,
  BlockDefinition,
  CadDocument,
  createId,
  detectHardwareCapabilities,
  dispatchWorkerOrFallback,
  ExpandedSymbolCategory,
  parseLffFont,
  recordRecentSymbolIds,
  searchSymbolLibrary,
  SectionStyle,
  StrokeFontFamily,
} from '@core/index';
import { SymbolSvgPreview } from './SymbolPreview';
import {
  METRIC_FASTENER_TABLE,
  METRIC_SIZES,
  MetricSize,
  PARAMETRIC_STANDARD_PART_COUNT,
  searchParametricStandardParts,
  StandardPartKind,
} from '@niche/index';
import { applyJsPluginDelta, runSandboxedJsPlugin, tryApplyJsPluginDelta } from '@scripting/index';

export type V4StudioTab = 'dynblock' | 'styles' | 'js' | 'symbols';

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
  initialTab = 'dynblock',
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
  const mountedRef = useRef(true);
  const liveDocRef = useRef(doc);
  liveDocRef.current = doc;
  const jsJobRef = useRef(0);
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
      jsJobRef.current++;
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
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          {(
            [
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
