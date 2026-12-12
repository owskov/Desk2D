/**
 * AILASER — "AI → Laser Studio": transform complex Adobe Illustrator (.ai), SVG, PDF, or
 * active Desk2D drawings into 100% laser-cut-ready multi-layer DXF/SVG files (CUT / SCORE /
 * ENGRAVE) without losing detail. Built on the shared BatchFileStudio (single file or batch).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppLanguage, CadDocument } from '@core/index';
import {
  BatchFileStudio,
  type BatchColumn,
  type BatchItemApi,
  type BatchOperation,
  type BatchPreviewViewport,
} from './batch/BatchFileStudio';
import type { BatchItem, BatchSource } from '../libs/batch/batchModel';
import { parseExternalCadFileForNesting } from './nestingFileLoader';
import {
  AI_LASER_PRESETS,
  applyAiLaserToDocument,
  getAiLaserPreset,
  prepareAiForLaser,
  writeAiLaserOutput,
  type AiLaserCurveMode,
  type AiLaserIslandMode,
  type AiLaserLayerOverride,
  type AiLaserMergeMode,
  type AiLaserOpenAction,
  type AiLaserOptions,
  type AiLaserOutputFormat,
  type AiLaserPresetId,
  type AiLaserResult,
  type AiLaserRole,
  AI_LASER_CHANGE_KINDS,
  type AiLaserChange,
  type AiLaserChangeKind,
} from '../libs/laser/aiToLaser';

interface AiLaserItemResult {
  res: AiLaserResult;
}

interface DrawingSourceData {
  doc: CadDocument;
  scopeIds: string[] | null;
}

export interface AiToLaserDialogProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  uiLang: AppLanguage;
  onApplyDoc: (updater: (d: CadDocument) => CadDocument, logMsg: string) => void;
  onDownload: (blob: Blob, fileName: string) => void;
  onLog: (msg: string) => void;
  onClose: () => void;
}

/** Before-view problem marks: theme-aware CSS tokens shared by the drawing and its legend. */
const ISLAND_COLOR = 'var(--ail-before-island, #c084fc)';
const OPEN_END_COLOR = 'var(--ail-before-open, #ef4444)';
const CROSSING_COLOR = 'var(--ail-before-crossing, #fb923c)';
const beforeMarksCache = new WeakMap<AiLaserResult, { island: boolean; openEnds: boolean; crossings: boolean }>();
/** Which explanatory marks the Before view draws for this result (computed once per result). */
function getBeforeMarks(r: AiLaserResult): { island: boolean; openEnds: boolean; crossings: boolean } {
  let m = beforeMarksCache.get(r);
  if (!m) {
    m = {
      island: r.preview.before.some((p) => p.tag === 'island'),
      openEnds: r.preview.beforeOpenEnds.length > 0,
      crossings: r.preview.crossingPoints.length > 0,
    };
    beforeMarksCache.set(r, m);
  }
  return m;
}
const ROLE_COLORS: Record<AiLaserRole, string> = {
  cut: '#ef4444',
  score: '#38bdf8',
  engrave: '#4ade80',
  ignore: '#64748b',
};

type PreviewFit = 'full' | 'cut';

/** What the "Show changes" overlay draws (state lives in the dialog; geometry is precomputed per run). */
interface ChangeView {
  show: boolean;
  hidden: ReadonlySet<AiLaserChangeKind>;
  focus: AiLaserChange | null;
}

const CHANGE_LABELS: Record<AiLaserChangeKind, { en: string; da: string }> = {
  removed: { en: 'Removed', da: 'Fjernet' },
  closed: { en: 'Gaps closed / joined', da: 'Gab lukket / samlet' },
  relayered: { en: 'Moved to SCORE / ENGRAVE', da: 'Flyttet til SCORE / ENGRAVE' },
  repaired: { en: 'Repaired / merged', da: 'Rettet / fusioneret' },
  bridge: { en: 'Bridges (tabs)', da: 'Broer (tabs)' },
  smoothed: { en: 'Smoothed paths', da: 'Glattede baner' },
  warning: { en: 'Needs attention', da: 'Kræver opmærksomhed' },
};

/** Smoothing usually touches almost every curve, so it starts hidden to keep the real fixes readable. */
const DEFAULT_HIDDEN_KINDS: ReadonlySet<AiLaserChangeKind> = new Set<AiLaserChangeKind>(['smoothed']);
/** Drawn markers per kind + reason (the focused spot is always drawn on top). */
const MAX_DRAWN_MARKERS_PER_REASON = 300;
/** Highlighted (coloured) path copies drawn per kind; the rest stay visible as the dimmed base. */
const MAX_HIGHLIGHTED_PATHS_PER_KIND = 1500;
const CHANGE_DRAW_RANK: Record<AiLaserChangeKind, number> = {
  smoothed: 0,
  closed: 1,
  relayered: 2,
  repaired: 3,
  bridge: 4,
  removed: 5,
  warning: 6,
};

/** Marker shape per kind (with a distinct colour AND dash pattern, so no category relies on colour alone). */
function changeMarker(kind: AiLaserChangeKind, x: number, y: number, r: number, key: string, inPreview = true): React.ReactNode {
  const cls = `ailaser-chg-mark k-${kind}`;
  const testId = inPreview ? 'ailaser-chg-mark' : undefined;
  switch (kind) {
    case 'removed':
      return (
        <path
          key={key}
          className={cls}
          data-kind={kind}
          data-testid={testId}
          d={`M${x - r} ${y - r}L${x + r} ${y + r}M${x - r} ${y + r}L${x + r} ${y - r}`}
          vectorEffect="non-scaling-stroke"
        />
      );
    case 'closed':
      return <circle key={key} className={cls} data-kind={kind} data-testid={testId} cx={x} cy={y} r={r} vectorEffect="non-scaling-stroke" />;
    case 'relayered':
      return (
        <path key={key} className={cls} data-kind={kind} data-testid={testId} d={`M${x} ${y + r}L${x + r} ${y}L${x} ${y - r}L${x - r} ${y}Z`} vectorEffect="non-scaling-stroke" />
      );
    case 'repaired':
    case 'bridge':
      return (
        <rect key={key} className={cls} data-kind={kind} data-testid={testId} x={x - r * 0.8} y={y - r * 0.8} width={r * 1.6} height={r * 1.6} vectorEffect="non-scaling-stroke" />
      );
    case 'warning':
      // Y is flipped by the parent group, so the apex at +r points up on screen.
      return (
        <path key={key} className={cls} data-kind={kind} data-testid={testId} d={`M${x} ${y + r * 0.95}L${x + r * 1.05} ${y - r * 0.95}L${x - r * 1.05} ${y - r * 0.95}Z`} vectorEffect="non-scaling-stroke" />
      );
    default:
      return null;
  }
}

/** Small legend glyph: a line sample in the kind's dash pattern plus its marker shape. */
function ChangeGlyph({ kind }: { kind: AiLaserChangeKind | 'unchanged' }): React.ReactElement {
  return (
    <svg className="ailaser-chg-glyph" viewBox="0 0 22 12" width={22} height={12} aria-hidden="true">
      <g fill="none">
        <path className={kind === 'unchanged' ? 'ailaser-chg-unchanged' : `ailaser-chg-path k-${kind}`} d="M1 6H12" />
        {kind !== 'unchanged' && kind !== 'smoothed' && <g transform="translate(0,12) scale(1,-1)">{changeMarker(kind, 17, 6, 3.6, 'g', false)}</g>}
      </g>
    </svg>
  );
}

/** Change items grouped once per result (never in the render loop). */
interface ChangeGroups {
  byKind: Record<AiLaserChangeKind, AiLaserChange[]>;
  byNote: AiLaserChange[][];
  /** Per summary key (`warn`, `n<i>`): more spots exist than were kept (shown as "n+"). */
  capped: Set<string>;
}
const changeGroupCache = new WeakMap<AiLaserResult, ChangeGroups>();
function getChangeGroups(r: AiLaserResult): ChangeGroups {
  const hit = changeGroupCache.get(r);
  if (hit) return hit;
  const byKind = Object.fromEntries(AI_LASER_CHANGE_KINDS.map((k) => [k, [] as AiLaserChange[]])) as Record<AiLaserChangeKind, AiLaserChange[]>;
  for (const c of r.preview.changes) byKind[c.kind].push(c);
  const byNote = r.noteLinks.map((link) => (link ? byKind[link.kind].filter((c) => link.subs.includes(c.sub)) : []));
  const cappedKeys = new Set(r.preview.cappedChanges);
  const capped = new Set<string>();
  if (r.preview.cappedChanges.some((k) => k.startsWith('warning:'))) capped.add('warn');
  r.noteLinks.forEach((link, i) => {
    if (link && link.subs.some((sub) => cappedKeys.has(`${link.kind}:${sub}`))) capped.add(`n${i}`);
  });
  const groups = { byKind, byNote, capped };
  changeGroupCache.set(r, groups);
  return groups;
}

/** Base frame of the preview (same maths as `getPreviewSize` and the SVG viewBox). */
function previewFrame(r: AiLaserResult, fit: PreviewFit) {
  const bb = (fit === 'cut' ? r.preview.cutBBox : null) ?? r.preview.bbox;
  if (!bb) return null;
  const w = Math.max(bb.maxX - bb.minX, 1e-6);
  const h = Math.max(bb.maxY - bb.minY, 1e-6);
  const pad = Math.max(w, h) * 0.04;
  return { baseW: w + pad * 2, baseH: h + pad * 2, cx: (bb.minX + bb.maxX) / 2, cy: (bb.minY + bb.maxY) / 2 };
}

function plural(n: number, enOne: string, enMany: string, daOne: string, daMany: string, da: boolean): string {
  if (da) return `${n} ${n === 1 ? daOne : daMany}`;
  return `${n} ${n === 1 ? enOne : enMany}`;
}

const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
  if (e.key === 'Enter') e.currentTarget.blur();
};

const AiLaserPreviewSvg = React.memo(function AiLaserPreviewSvg({
  result,
  side,
  fit,
  viewport,
  thumb = false,
  da,
  changes,
}: {
  result: AiLaserResult;
  side: 'before' | 'after';
  fit: PreviewFit;
  viewport?: BatchPreviewViewport;
  thumb?: boolean;
  da: boolean;
  changes?: ChangeView;
}) {
  const bb = (fit === 'cut' ? result.preview.cutBBox : null) ?? result.preview.bbox;
  const paths = side === 'before' ? result.preview.before : result.preview.after;
  const showChanges = Boolean(!thumb && changes?.show);
  const overlayOn = showChanges && side === 'after';
  const hidden = changes?.hidden ?? DEFAULT_HIDDEN_KINDS;
  const hiddenKey = [...hidden].sort().join(',');
  // Highlighted output paths: rebuilt only when the result or the visible categories change (never on zoom/pan).
  const changedPathNodes = useMemo(() => {
    if (!overlayOn) return null;
    const visible = (k: AiLaserChangeKind) => !hidden.has(k);
    const layered: Array<{ k: AiLaserChangeKind; d: string; i: number }> = [];
    // Highlight copies are capped per kind so a huge file (e.g. smoothing on every path) never doubles the DOM.
    const perKind = new Map<AiLaserChangeKind, number>();
    paths.forEach((p, i) => {
      const k = p.chg && visible(p.chg) ? p.chg : p.smooth && visible('smoothed') ? 'smoothed' : null;
      if (!k) return;
      const n = perKind.get(k) ?? 0;
      if (n >= MAX_HIGHLIGHTED_PATHS_PER_KIND) return;
      perKind.set(k, n + 1);
      layered.push({ k, d: p.d, i });
    });
    // Smoothed underneath, warnings on top.
    layered.sort((a, b) => CHANGE_DRAW_RANK[a.k] - CHANGE_DRAW_RANK[b.k] || a.i - b.i);
    const removed = visible('removed')
      ? result.preview.changes.filter((c) => c.kind === 'removed' && c.d)
      : [];
    return (
      <g className="ailaser-chg-layer" data-testid="ailaser-chg-layer">
        {layered.map((p) => (
          <path key={`c${p.i}`} d={p.d} className={`ailaser-chg-path k-${p.k}`} data-chg={p.k} data-testid="ailaser-chg-path" vectorEffect="non-scaling-stroke" />
        ))}
        {removed.map((c, i) => (
          <path key={`r${i}`} d={c.d} className="ailaser-chg-path k-removed" data-chg="removed" data-testid="ailaser-chg-removed" vectorEffect="non-scaling-stroke" />
        ))}
      </g>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlayOn, paths, result, hiddenKey]);
  const markerNodes = useMemo(() => {
    const out: React.ReactNode[] = [];
    if (!overlayOn) return out;
    const drawn = new Map<string, number>();
    const add = (kind: AiLaserChangeKind, reason: string, x: number, y: number, key: string) => {
      const budgetKey = `${kind}:${reason}`;
      const n = drawn.get(budgetKey) ?? 0;
      if (n >= MAX_DRAWN_MARKERS_PER_REASON) return;
      drawn.set(budgetKey, n + 1);
      out.push(
        <g key={key} transform={`translate(${x} ${y})`}>
          {changeMarker(kind, 0, 0, 1, key)}
        </g>,
      );
    };
    for (let i = 0; i < result.preview.changes.length; i++) {
      const c = result.preview.changes[i];
      // Open CUT paths are marked at both ends below (one change item per path, two ends).
      if (c.kind === 'smoothed' || hidden.has(c.kind) || c.sub === 'open') continue;
      add(c.kind, c.sub, c.at.x, c.at.y, `m${i}`);
    }
    if (!hidden.has('warning')) {
      const ends = result.preview.afterOpenEnds;
      for (let i = 0; i < ends.length; i++) add('warning', 'open-end', ends[i].x, ends[i].y, `o${i}`);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlayOn, result, hiddenKey]);
  const pathNodes = useMemo(
    () =>
      paths.map((p, i) => {
        const isIslandTag = p.tag === 'island';
        // Island tags only exist in Before; the theme-aware colour goes through `style` (var() in an attribute is not portable).
        const stroke = isIslandTag ? undefined : ROLE_COLORS[p.role];
        const strokeWidth = isIslandTag ? 2.2 : p.role === 'cut' ? 1.5 : p.role === 'ignore' ? 0.9 : 1.25;
        const dash = isIslandTag ? '5 3' : p.role === 'ignore' ? '3 3' : undefined;
        const opacity = p.role === 'ignore' ? 0.45 : 1;
        return (
          <path
            key={`${p.role}-${p.tag ?? 'p'}-${i}`}
            d={p.d}
            data-role={p.role}
            data-tag={p.tag}
            stroke={stroke}
            style={isIslandTag ? { stroke: ISLAND_COLOR } : undefined}
            strokeWidth={strokeWidth}
            strokeOpacity={opacity}
            strokeDasharray={dash}
            vectorEffect="non-scaling-stroke"
          />
        );
      }),
    [paths],
  );
  if (!bb) {
    return <div className="bfs-preview-empty bfs-dim">{da ? 'Intet at vise.' : 'Nothing to draw.'}</div>;
  }
  const w = Math.max(bb.maxX - bb.minX, 1e-6);
  const h = Math.max(bb.maxY - bb.minY, 1e-6);
  const pad = Math.max(w, h) * 0.04;
  const baseW = w + pad * 2;
  const baseH = h + pad * 2;
  const cx0 = (bb.minX + bb.maxX) / 2;
  const cy0 = (bb.minY + bb.maxY) / 2;

  let viewX = bb.minX - pad;
  let viewY = -(bb.maxY + pad);
  let viewW = baseW;
  let viewH = baseH;
  if (!thumb && viewport && Number.isFinite(viewport.aspect) && viewport.aspect > 0.05) {
    const z = Math.max(1, Math.min(50, viewport.zoom));
    const aspect = viewport.aspect;
    const fitW = Math.max(baseW, baseH * aspect);
    const fitH = fitW / aspect;
    viewW = fitW / z;
    viewH = fitH / z;
    const cx = cx0 + viewport.panX * baseW;
    const cy = cy0 + viewport.panY * baseH;
    viewX = cx - viewW / 2;
    viewY = -(cy + viewH / 2);
  }
  const viewBox = `${viewX} ${viewY} ${viewW} ${viewH}`;
  const dotR = !thumb && viewport ? Math.min(viewW, viewH) * 0.011 : Math.max(w, h) * 0.009;
  const label =
    side === 'before'
      ? da
        ? 'Original Illustrator-grafik'
        : 'Original Illustrator artwork'
      : da
        ? 'Laserklar geometri (CUT / SCORE / ENGRAVE)'
        : 'Laser-ready geometry (CUT / SCORE / ENGRAVE)';

  // Marker size follows the zoom through a CSS variable, so the (memoised) marker list is never rebuilt on zoom/pan.
  const markerScale = { '--ail-mr': String(dotR * 1.35) } as React.CSSProperties;
  const focus = showChanges ? changes?.focus : null;
  const focusPad = focus ? Math.max(Math.min(viewW, viewH) * 0.05, (focus.bbox.maxX - focus.bbox.minX) * 0.15, (focus.bbox.maxY - focus.bbox.minY) * 0.15) : 0;
  // The dashed box is kept inside the visible frame (a big spot never runs off the preview edges).
  let focusRect: { x: number; y: number; w: number; h: number } | null = null;
  if (focus) {
    const insX = viewW * 0.015;
    const insY = viewH * 0.015;
    const worldTop = -viewY;
    const worldBottom = -(viewY + viewH);
    const x0 = Math.max(focus.bbox.minX - focusPad, viewX + insX);
    const x1 = Math.min(focus.bbox.maxX + focusPad, viewX + viewW - insX);
    const y0 = Math.max(focus.bbox.minY - focusPad, worldBottom + insY);
    const y1 = Math.min(focus.bbox.maxY + focusPad, worldTop - insY);
    focusRect =
      x1 > x0 && y1 > y0
        ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
        : {
            x: focus.bbox.minX - focusPad,
            y: focus.bbox.minY - focusPad,
            w: focus.bbox.maxX - focus.bbox.minX + focusPad * 2,
            h: focus.bbox.maxY - focus.bbox.minY + focusPad * 2,
          };
  }

  return (
    <svg
      viewBox={viewBox}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={overlayOn ? `${label} — ${da ? 'ændringer fremhævet' : 'changes highlighted'}` : label}
      data-paths={paths.length}
      data-changes={overlayOn ? 'on' : undefined}
    >
      <g transform="scale(1,-1)" fill="none" strokeLinejoin="round" strokeLinecap="round">
        <g className={overlayOn ? 'ailaser-dim' : undefined}>{pathNodes}</g>
        {changedPathNodes}
        {(markerNodes.length > 0 || (overlayOn && focus)) && (
          <g className="ailaser-chg-marks" style={markerScale}>
            {markerNodes}
            {overlayOn && focus && focus.sub !== 'open' && focus.kind !== 'smoothed' && (
              <g transform={`translate(${focus.at.x} ${focus.at.y})`}>{changeMarker(focus.kind, 0, 0, 1, 'focus-mark', false)}</g>
            )}
          </g>
        )}
        {focusRect && (
          <rect
            className="ailaser-chg-focus"
            data-testid="ailaser-chg-focus"
            x={focusRect.x}
            y={focusRect.y}
            width={focusRect.w}
            height={focusRect.h}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {!thumb &&
          side === 'before' &&
          result.preview.beforeOpenEnds.slice(0, 120).map((pt, i) => (
            <circle key={`bo-${i}`} cx={pt.x} cy={pt.y} r={dotR * 0.85} style={{ fill: OPEN_END_COLOR }} data-testid="ailaser-before-open-end" />
          ))}
        {!thumb &&
          side === 'before' &&
          result.preview.crossingPoints.map((pt, i) => (
            <circle
              key={`bc-${i}`}
              cx={pt.x}
              cy={pt.y}
              r={dotR * 1.4}
              fill="none"
              style={{ stroke: CROSSING_COLOR }}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              data-testid="ailaser-before-crossing"
            />
          ))}
        {!thumb &&
          side === 'after' &&
          !overlayOn &&
          result.preview.bridgePoints.map((pt, i) => (
            <circle key={`ab-${i}`} cx={pt.x} cy={pt.y} r={dotR * 1.1} fill="#2dd4bf" data-testid="ailaser-after-bridge" />
          ))}
        {!thumb &&
          side === 'after' &&
          !overlayOn &&
          result.preview.thinWebPoints.map((pt, i) => (
            <circle key={`aw-${i}`} cx={pt.x} cy={pt.y} r={dotR * 1.0} fill="#facc15" data-testid="ailaser-after-thin-web" />
          ))}
        {side === 'after' &&
          !overlayOn &&
          result.preview.afterOpenEnds.slice(0, 120).map((pt, i) => (
            <circle key={`ao-${i}`} cx={pt.x} cy={pt.y} r={dotR} fill="#ef4444" data-testid={thumb ? undefined : 'ailaser-after-open-end'} />
          ))}
      </g>
    </svg>
  );
});

const LAYER_FIELD_PREFIX = 'layer:';
const RULE_SKIP_HIDDEN = 'ignoreHiddenLayers';
const RULE_MERGE_OVERLAPS = 'mergeOverlaps';
const RULE_BRIDGE_ISLANDS = 'bridgeIslands';
const RULE_FIT_ARCS = 'fitArcs';

function extractLayerOverrides(
  base: Record<string, AiLaserLayerOverride>,
  fields: Record<string, string>,
): Record<string, AiLaserLayerOverride> {
  const out: Record<string, AiLaserLayerOverride> = { ...base };
  for (const [k, v] of Object.entries(fields)) {
    if (!k.startsWith(LAYER_FIELD_PREFIX)) continue;
    const layerName = k.slice(LAYER_FIELD_PREFIX.length);
    if (v === 'auto' || v === 'cut' || v === 'score' || v === 'engrave' || v === 'ignore') {
      out[layerName] = v;
    }
  }
  return out;
}

export function AiToLaserDialog(props: AiToLaserDialogProps): React.ReactElement {
  const { doc, selectedIds, uiLang, onApplyDoc, onDownload, onLog, onClose } = props;
  const da = uiLang === 'da';

  const [options, setOptions] = useState<AiLaserOptions>(() => getAiLaserPreset('auto'));
  const [fit, setFitState] = useState<PreviewFit>('full');
  // Bumped on every Fit click so "Fit full" also resets zoom when it is already the active mode.
  const [fitNonce, setFitNonce] = useState(0);
  // "Show changes" overlay: on by default so Before vs After differences are visible at a glance (D2D-20261211-D8798D).
  const [showChanges, setShowChanges] = useState(true);
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<AiLaserChangeKind>>(DEFAULT_HIDDEN_KINDS);
  // Smoothed paths start hidden — except on a file where smoothing is the ONLY geometry change (else After looks
  // unchanged, the original complaint), until the user toggles that chip on this file.
  const [smoothedTouched, setSmoothedTouched] = useState(false);
  const hiddenNoSmoothed = useMemo<ReadonlySet<AiLaserChangeKind>>(() => {
    const next = new Set(hiddenKinds);
    next.delete('smoothed');
    return next;
  }, [hiddenKinds]);
  const hiddenFor = (res: AiLaserResult): ReadonlySet<AiLaserChangeKind> => {
    if (smoothedTouched || !hiddenKinds.has('smoothed')) return hiddenKinds;
    const c = res.preview.changeCounts;
    // Warnings are not geometry changes: smoothing + a ▲ would still look unchanged otherwise (council R6).
    return c.smoothed > 0 && AI_LASER_CHANGE_KINDS.every((k) => k === 'smoothed' || k === 'warning' || !c[k]) ? hiddenNoSmoothed : hiddenKinds;
  };
  // The focused result is held weakly so a replaced/removed result (heavy .ai files) can be garbage-collected.
  const [focus, setFocus] = useState<{ res: WeakRef<AiLaserResult>; key: string; idx: number; change: AiLaserChange } | null>(null);
  const focusOn = (res: AiLaserResult) => (focus && focus.res.deref() === res ? focus : null);
  const lastApiRef = useRef<BatchItemApi | null>(null);
  // Result of the file shown in the preview: a focus on any other (older / other file) result is dropped.
  const shownResRef = useRef<AiLaserResult | null>(null);
  const shownItemIdRef = useRef<string | null>(null);
  const onSelectionChange = useCallback((item: BatchItem<AiLaserItemResult> | null) => {
    const res = item?.result?.res ?? null;
    shownResRef.current = res;
    // The "smoothing-only → show it" default is per file: a choice made on one file does not carry over to the next
    // (re-processing the same file keeps it).
    if ((item?.id ?? null) !== shownItemIdRef.current) {
      shownItemIdRef.current = item?.id ?? null;
      setSmoothedTouched(false);
    }
    setFocus((f) => (f && f.res.deref() !== res ? null : f));
  }, []);
  const setFit = (f: PreviewFit) => {
    setFitState(f);
    setFitNonce((n) => n + 1);
    setFocus(null);
  };
  // Stable view objects so the memoised previews only re-render when the overlay really changes.
  const plainView = useMemo<ChangeView>(() => ({ show: showChanges, hidden: hiddenKinds, focus: null }), [showChanges, hiddenKinds]);
  const focusView = useMemo<ChangeView | null>(() => (focus ? { ...plainView, focus: focus.change } : null), [plainView, focus]);
  const smoothView = useMemo<ChangeView>(() => ({ show: showChanges, hidden: hiddenNoSmoothed, focus: null }), [showChanges, hiddenNoSmoothed]);
  const smoothFocusView = useMemo<ChangeView | null>(() => (focus ? { ...smoothView, focus: focus.change } : null), [smoothView, focus]);
  const changeViewFor = (res: AiLaserResult): ChangeView => {
    const smooth = hiddenFor(res) !== hiddenKinds;
    if (focusOn(res)) return (smooth ? smoothFocusView : focusView) ?? plainView;
    return smooth ? smoothView : plainView;
  };
  const toggleKind = (k: AiLaserChangeKind, res: AiLaserResult) => {
    const shownHidden = hiddenFor(res);
    // Hiding the category of the highlighted spot also clears that highlight.
    if (!shownHidden.has(k) && focus?.change.kind === k) setFocus(null);
    if (k === 'smoothed') setSmoothedTouched(true);
    const next = new Set(hiddenKinds);
    if (shownHidden.has(k)) next.delete(k);
    else next.add(k);
    setHiddenKinds(next);
  };
  /** Zoom the synchronized preview so a change fills about a quarter of the frame. */
  const zoomToChange = (res: AiLaserResult, c: AiLaserChange, api: BatchItemApi, fitMode: PreviewFit) => {
    const fr = previewFrame(res, fitMode);
    if (!fr || !api.focusPreview) return;
    api.focusPreview({
      cx: ((c.bbox.minX + c.bbox.maxX) / 2 - fr.cx) / fr.baseW,
      cy: ((c.bbox.minY + c.bbox.maxY) / 2 - fr.cy) / fr.baseH,
      // Never zoom closer than ~3 % of the artwork, so a tiny gap still shows its surroundings.
      w: Math.max(c.bbox.maxX - c.bbox.minX, Math.max(fr.baseW, fr.baseH) * 0.03) / fr.baseW,
      h: Math.max(c.bbox.maxY - c.bbox.minY, Math.max(fr.baseW, fr.baseH) * 0.03) / fr.baseH,
    });
  };
  // A spot outside the CUT frame cannot be reached in "Fit cut": switch to "Fit full" and zoom after the frame changed.
  const pendingZoomRef = useRef<{ res: AiLaserResult; change: AiLaserChange; api: BatchItemApi } | null>(null);
  useEffect(() => {
    const p = pendingZoomRef.current;
    if (!p) return;
    pendingZoomRef.current = null;
    zoomToChange(p.res, p.change, p.api, fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit, fitNonce]);
  /** Zoom to the next spot of a summary line (cycles on repeated clicks). */
  const goToChange = (res: AiLaserResult, key: string, list: readonly AiLaserChange[], api: BatchItemApi) => {
    if (list.length === 0) return;
    lastApiRef.current = api;
    const cur = focusOn(res);
    const same = cur !== null && cur.key === key;
    // Clicking the active line of a single spot again clears the focus and fits the whole drawing.
    if (same && list.length === 1) {
      setFocus(null);
      api.resetPreview?.();
      return;
    }
    const idx = same && cur ? (cur.idx + 1) % list.length : 0;
    const c = list[idx];
    // Keep only the location (not a removed outline's `d`), so a replaced result can be freed completely.
    setFocus({ res: new WeakRef(res), key, idx, change: { kind: c.kind, sub: c.sub, at: c.at, bbox: c.bbox } });
    setShowChanges(true);
    if (hiddenFor(res).has(c.kind)) toggleKind(c.kind, res);
    // Decide by the spot itself (boxes are padded, so a spot ON the outer CUT contour must not switch the fit).
    const cutBox = res.preview.cutBBox;
    const outsideCut =
      fit === 'cut' && cutBox !== null && (c.at.x < cutBox.minX || c.at.x > cutBox.maxX || c.at.y < cutBox.minY || c.at.y > cutBox.maxY);
    if (outsideCut) {
      pendingZoomRef.current = { res, change: c, api };
      setFitState('full');
      setFitNonce((n) => n + 1);
      return;
    }
    zoomToChange(res, c, api, fit);
  };
  const parsedCache = useRef(new Map<string, { doc: CadDocument; warnings: string[] }>());

  const patchOptions = (patch: Partial<AiLaserOptions>) => setOptions((prev) => ({ ...prev, ...patch }));
  const selectPreset = (id: AiLaserPresetId) => {
    setOptions(getAiLaserPreset(id));
  };

  // Load current drawing (or current selection when noun-first) as Row 1 when non-empty
  const initialSources = useMemo<BatchSource[]>(() => {
    if (doc.entities.length === 0) return [];
    const scope = selectedIds.size > 0 ? [...selectedIds].filter((id) => doc.entities.some((e) => e.id === id)) : null;
    const label =
      scope && scope.length > 0
        ? da
          ? `Markering (${scope.length}) — ${doc.name}`
          : `Selection (${scope.length}) — ${doc.name}`
        : da
          ? `Aktuel tegning — ${doc.name}`
          : `Current drawing — ${doc.name}`;
    return [{ kind: 'custom', label, data: { doc, scopeIds: scope && scope.length > 0 ? scope : null } satisfies DrawingSourceData }];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const optionsRef = useRef(options);
  optionsRef.current = options;
  const uiLangRef = useRef(uiLang);
  uiLangRef.current = uiLang;

  const process = useCallback(async (item: BatchItem<AiLaserItemResult>) => {
    const isDa = uiLangRef.current === 'da';
    let parsed: { doc: CadDocument; warnings: string[] } | { error: string } | undefined = parsedCache.current.get(item.id);
    if (!parsed) {
      if (item.source.kind === 'custom') {
        const data = item.source.data as DrawingSourceData;
        parsed = { doc: data.doc, warnings: [] };
      } else {
        const file = item.source.file as File;
        const res = await parseExternalCadFileForNesting(file, 'mm');
        parsed = !res.ok
          ? { error: res.error }
          : res.doc.entities.length === 0
            ? {
                error: isDa
                  ? 'Ingen redigerbare vektorbaner blev fundet i filen. Gem igen i Adobe Illustrator med "Create PDF Compatible File" aktiveret (eller eksportér SVG / DXF).'
                  : 'No editable vector paths were found in this file. In Adobe Illustrator, re-save with "Create PDF Compatible File" enabled (or export SVG / DXF).',
              }
            : { doc: res.doc, warnings: res.warnings };
      }
      if (!('error' in parsed)) parsedCache.current.set(item.id, parsed);
    }
    if ('error' in parsed) return { error: parsed.error };

    const cur = optionsRef.current;
    const ov = item.overrides;
    const effectiveOpts: AiLaserOptions = {
      ...cur,
      layerRoles: extractLayerOverrides(cur.layerRoles, item.fields),
      ignoreHiddenLayers: typeof ov[RULE_SKIP_HIDDEN] === 'boolean' ? ov[RULE_SKIP_HIDDEN] : cur.ignoreHiddenLayers,
      mergeOverlappingCuts:
        typeof ov[RULE_MERGE_OVERLAPS] === 'boolean'
          ? ov[RULE_MERGE_OVERLAPS]
            ? cur.mergeOverlappingCuts === 'off'
              ? 'all-cut'
              : cur.mergeOverlappingCuts
            : 'off'
          : cur.mergeOverlappingCuts,
      floatingIslands:
        typeof ov[RULE_BRIDGE_ISLANDS] === 'boolean'
          ? ov[RULE_BRIDGE_ISLANDS]
            ? cur.floatingIslands === 'warn'
              ? 'bridge'
              : cur.floatingIslands
            : 'warn'
          : cur.floatingIslands,
      curveMode: typeof ov[RULE_FIT_ARCS] === 'boolean' ? (ov[RULE_FIT_ARCS] ? 'fit-arcs' : 'exact') : cur.curveMode,
    };

    const scopeIds = item.source.kind === 'custom' ? (item.source.data as DrawingSourceData).scopeIds : null;
    const res = prepareAiForLaser(parsed.doc, effectiveOpts, scopeIds ? new Set(scopeIds) : null, uiLangRef.current);
    return { result: { res }, warnings: [...parsed.warnings, ...res.warnings] };
  }, []);

  const columns = useMemo<BatchColumn<AiLaserItemResult>[]>(() => {
    const numCol = (
      id: string,
      header: string,
      title: string,
      fn: (r: AiLaserResult) => number,
      errWhenPositive = false,
    ): BatchColumn<AiLaserItemResult> => ({
      id,
      header,
      title,
      align: 'right',
      value: (it) => (it.result ? fn(it.result.res) : null),
      render: (it) => {
        if (!it.result) return '';
        const v = fn(it.result.res);
        if (v === 0) return <span className="bfs-dim">0</span>;
        return errWhenPositive ? <span className="bfs-err-text">{v}</span> : v;
      },
    });
    return [
      {
        id: 'thumb',
        header: da ? 'Efter' : 'After',
        title: da ? 'Laserklar forhåndsvisning' : 'Laser-ready preview',
        align: 'center',
        sortable: false,
        value: () => null,
        render: (it) =>
          it.result ? (
            <span className="laser-thumb" aria-hidden="true">
              <AiLaserPreviewSvg result={it.result.res} side="after" fit="cut" thumb da={da} />
            </span>
          ) : null,
      },
      numCol('cut', 'CUT', da ? 'Lukkede skærekonturer (CUT)' : 'Cut contours (CUT)', (r) => r.stats.cutCount),
      numCol('score', 'SCR', da ? 'Rids / interne detaljestreger (SCORE)' : 'Score / internal detail paths (SCORE)', (r) => r.stats.scoreCount),
      numCol('engrave', 'ENG', da ? 'Graveringskonturer (ENGRAVE)' : 'Engrave paths (ENGRAVE)', (r) => r.stats.engraveCount),
      numCol('open', da ? 'Åbne' : 'Open', da ? 'Tilbageværende åbne CUT-konturer (bør være 0)' : 'Remaining open CUT contours (should be 0)', (r) => r.stats.openCutsAfter, true),
      numCol('cross', da ? 'Kryds' : 'Cross', da ? 'Overlappende snit-kryds (bør være 0)' : 'Overlapping CUT crossings (should be 0)', (r) => r.stats.crossingsAfter, true),
      numCol('islands', da ? 'Øer' : 'Isl', da ? 'Ubrobyggede løse øer (bør være 0)' : 'Unbridged floating islands (should be 0)', (r) => r.stats.floatingIslandsAfter, true),
      {
        id: 'size',
        header: 'mm',
        title: da ? 'Fysisk bredde × højde i mm' : 'Physical width × height in mm',
        align: 'right',
        value: (it) => (it.result ? it.result.res.stats.widthMm : null),
        render: (it) =>
          it.result ? (
            <span className="bfs-dim">
              {it.result.res.stats.widthMm}×{it.result.res.stats.heightMm}
            </span>
          ) : (
            ''
          ),
      },
    ];
  }, [da]);

  // Include outputFormat unconditionally so per-file `bfs-override-fitArcs` (exact) overrides also revalidate on format switch
  const configKey = JSON.stringify({ ...options, uiLang });
  const outputKey = options.outputFormat;

  const renderDetails = useCallback(
    (item: BatchItem<AiLaserItemResult>, api: BatchItemApi) => {
      if (!item.result) return null;
      const r = item.result.res;
      const s = r.stats;
      const effectiveOverrides = extractLayerOverrides(options.layerRoles, item.fields);
      const groups = getChangeGroups(r);
      const counts = r.preview.changeCounts;
      const beforeMarks = getBeforeMarks(r);
      // Import + processing warnings, exactly what drives the row status ("Check").
      const hasWarnings = (item.warnings?.length ?? r.warnings.length) > 0;
      const totalChanges = AI_LASER_CHANGE_KINDS.reduce((acc, k) => acc + counts[k], 0);
      const warnList = groups.byKind.warning;
      const focusHere = focusOn(r);
      const focusList = (key: string): readonly AiLaserChange[] =>
        key === 'warn' ? warnList : (groups.byNote[Number(key.slice(1))] ?? []);
      const noteButton = (key: string, kind: AiLaserChangeKind, text: string, list: readonly AiLaserChange[]) => {
        const active = focusHere?.key === key;
        return (
          <button
            type="button"
            className={`ailaser-note-btn ${active ? 'active' : ''}`}
            data-testid={`ailaser-note-zoom-${key}`}
            data-kind={kind}
            title={da ? 'Zoom til stedet i forhåndsvisningen (klik igen for næste)' : 'Zoom to the spot in the preview (click again for the next one)'}
            onClick={() => goToChange(r, key, list, api)}
          >
            <ChangeGlyph kind={kind} />
            <span className="ailaser-note-text">{text}</span>
            <span className="ailaser-note-pos">
              {active && focusHere ? `${focusHere.idx + 1}/${list.length}${groups.capped.has(key) ? '+' : ''} ›` : da ? 'Vis ›' : 'Show ›'}
            </span>
          </button>
        );
      };
      return (
        <div className="laser-details ailaser-details" data-testid="ailaser-details">
          <div className="ailaser-scorebar" data-testid="ailaser-scorebar">
            {/* Same rule as the file-list status: ANY warning (import or processing) → no "✓". No count here — warning lines and
                spots count different things (council R6); the summary below lists them. */}
            <span className={`ailaser-badge ${r.ready && !hasWarnings ? 'ready' : 'warn'}`} data-testid="ailaser-ready-badge">
              {r.ready && !hasWarnings
                ? da
                  ? '✓ 100 % laserklar'
                  : '✓ Laser-ready'
                : r.ready
                  ? da
                    ? '⚠ Laserklar — tjek advarsler'
                    : '⚠ Laser-ready — check warnings'
                  : da
                    ? '⚠ Tjek advarsler'
                    : '⚠ Check warnings'}
            </span>
            <span>
              <b>{s.cutCount}</b> CUT · <b>{s.scoreCount}</b> SCORE · <b>{s.engraveCount}</b> ENGRAVE
            </span>
            <span>
              {da ? 'Åbne:' : 'Open:'} {s.openCutsBefore}→<b className={s.openCutsAfter > 0 ? 'bfs-err-text' : ''}>{s.openCutsAfter}</b>
            </span>
            <span>
              {da ? 'Kryds:' : 'Crossings:'} {s.crossingsBefore}→<b className={s.crossingsAfter > 0 ? 'bfs-err-text' : ''}>{s.crossingsAfter}</b>
            </span>
            {(s.selfIntersectionsBefore > 0 || s.selfIntersectionsAfter > 0) && (
              <span>
                {da ? 'Selv-X:' : 'Self-X:'} {s.selfIntersectionsBefore}→
                <b className={s.selfIntersectionsAfter > 0 ? 'bfs-err-text' : ''}>{s.selfIntersectionsAfter}</b>
              </span>
            )}
            <span>
              {da ? 'Øer:' : 'Islands:'} {s.floatingIslandsBefore}→<b className={s.floatingIslandsAfter > 0 ? 'bfs-err-text' : ''}>{s.floatingIslandsAfter}</b>
              {s.islandsBridged > 0 ? ` (${s.islandsBridged} ${da ? 'brobygget' : 'bridged'})` : ''}
            </span>
            <span>
              {da ? 'Buer:' : 'Arcs:'} <b>{s.arcsFitted}</b> · {da ? 'Knuder:' : 'Nodes:'} {s.verticesBefore}→{s.verticesAfter}
            </span>
            <span>
              <b>
                {s.widthMm} × {s.heightMm} mm
              </b>
            </span>
          </div>

          <div className="laser-legend" aria-label={da ? 'Signaturforklaring' : 'Legend'}>
            <button
              type="button"
              className={`bfs-seg-btn ailaser-chg-toggle ${showChanges ? 'active' : ''}`}
              aria-pressed={showChanges}
              data-testid="ailaser-show-changes"
              title={
                da
                  ? 'Gråt = uændret. Farve, stiplet streg og symbol viser hvad der blev ændret i Efter-visningen.'
                  : 'Grey = unchanged. Colour, dash pattern and symbol show what changed in the After view.'
              }
              onClick={() => {
                if (showChanges) setFocus(null);
                setShowChanges(!showChanges);
              }}
            >
              {showChanges ? '◉ ' : '○ '}
              {da ? 'Vis ændringer' : 'Show changes'}
            </button>
            <span className="bfs-seg" role="group" aria-label={da ? 'Forhåndsvisningszoom' : 'Preview zoom'}>
              <button
                type="button"
                className={`bfs-seg-btn ${fit === 'full' ? 'active' : ''}`}
                aria-pressed={fit === 'full'}
                data-testid="ailaser-fit-full"
                onClick={() => setFit('full')}
              >
                {da ? 'Vis alt' : 'Fit full'}
              </button>
              <button
                type="button"
                className={`bfs-seg-btn ${fit === 'cut' ? 'active' : ''}`}
                aria-pressed={fit === 'cut'}
                data-testid="ailaser-fit-cut"
                onClick={() => setFit('cut')}
              >
                {da ? 'Zoom på emne' : 'Fit cut'}
              </button>
            </span>
            {showChanges && (
              <span
                className="laser-legend-item bfs-dim"
                data-testid="ailaser-role-legend-note"
                title={da ? 'Med "Vis ændringer" er uændret geometri grå i Efter; rollefarverne gælder Før-visningen.' : 'With "Show changes" on, unchanged geometry is grey in After; the role colours apply to the Before view.'}
              >
                {da ? 'Før:' : 'Before:'}
              </span>
            )}
            <span className="laser-legend-item">
              <span className="laser-swatch" style={{ background: ROLE_COLORS.cut }} /> CUT
            </span>
            <span className="laser-legend-item">
              <span className="laser-swatch" style={{ background: ROLE_COLORS.score }} /> SCORE
            </span>
            <span className="laser-legend-item">
              <span className="laser-swatch" style={{ background: ROLE_COLORS.engrave }} /> ENGRAVE
            </span>
            <span className="laser-legend-item">
              {/* Drawn dashed in the preview, so the swatch is dashed too (user-test R6). */}
              <span className="laser-swatch laser-swatch-dash" style={{ color: ROLE_COLORS.ignore }} /> {da ? 'Ignoreret' : 'Ignored'}
            </span>
            {/* User-test R5: explain every mark the Before view draws (only those present in this file). */}
            {beforeMarks.island && (
              <span className="laser-legend-item" data-testid="ailaser-before-legend-island">
                <span className="laser-swatch laser-swatch-dash" style={{ color: ISLAND_COLOR }} /> {da ? 'Løs ø (før)' : 'Floating island (before)'}
              </span>
            )}
            {beforeMarks.openEnds && (
              <span className="laser-legend-item" data-testid="ailaser-before-legend-open">
                <span className="laser-swatch-dot" style={{ background: OPEN_END_COLOR }} /> {da ? 'Åben ende' : 'Open end'}
              </span>
            )}
            {beforeMarks.crossings && (
              <span className="laser-legend-item" data-testid="ailaser-before-legend-crossing">
                <span className="laser-swatch-ring" style={{ borderColor: CROSSING_COLOR }} /> {da ? 'Krydsning' : 'Crossing'}
              </span>
            )}
            {!showChanges && s.islandsBridged > 0 && (
              <span className="laser-legend-item">
                <span className="laser-swatch" style={{ background: '#2dd4bf' }} /> {da ? 'Stensil-broer' : 'Stencil bridges'}
              </span>
            )}
            {!showChanges && s.thinWebsCount > 0 && (
              <span className="laser-legend-item">
                <span className="laser-swatch" style={{ background: '#facc15' }} /> {da ? 'Tynd bro' : 'Thin web'}
              </span>
            )}
          </div>

          {showChanges && (
            <div
              className="laser-legend ailaser-chg-legend"
              role="group"
              aria-label={da ? 'Ændringer i Efter-visningen (klik for at vise/skjule)' : 'Changes in the After view (click to show/hide)'}
              data-testid="ailaser-chg-legend"
            >
              <span className="laser-legend-item">
                <ChangeGlyph kind="unchanged" /> {da ? 'Uændret' : 'Unchanged'}
              </span>
              {totalChanges === 0 ? (
                <span className="bfs-dim" data-testid="ailaser-chg-none">
                  {r.ready && r.notes.length === 0
                    ? da
                      ? 'Ingen ændringer — filen var allerede laserklar.'
                      : 'No changes — the file was already laser-ready.'
                    : da
                      ? 'Ingen ændringer at vise i tegningen — se opsummering og advarsler nedenfor.'
                      : 'No changes to show in the drawing — see the summary and warnings below.'}
                </span>
              ) : (
                AI_LASER_CHANGE_KINDS.filter((k) => counts[k] > 0).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="ailaser-chg-chip"
                    aria-pressed={!hiddenFor(r).has(k)}
                    data-testid={`ailaser-chg-chip-${k}`}
                    title={
                      da
                        ? 'Antal steder (baner / konturer) i Efter-visningen — opsummeringen kan tælle segmenter eller buer. Klik for at vise / skjule.'
                        : 'Number of spots (paths / contours) in the After view — the summary may count segments or arcs. Click to show / hide.'
                    }
                    onClick={() => toggleKind(k, r)}
                  >
                    <ChangeGlyph kind={k} /> <span className="ailaser-chg-chip-label">{da ? CHANGE_LABELS[k].da : CHANGE_LABELS[k].en}</span>{' '}
                    <b>{counts[k]}</b>
                  </button>
                ))
              )}
              {totalChanges > 0 && (
                <span className="bfs-dim ailaser-chg-hint">
                  {da ? 'Klik en linje i opsummeringen nedenfor for at zoome dertil.' : 'Click a line in the summary below to zoom to it.'}
                </span>
              )}
            </div>
          )}
          {r.layers.length > 0 && (
            <div className="ailaser-layers" data-testid="ailaser-layers">
              <span className="ailaser-layers-title">{da ? 'Lag-mapping:' : 'Layer mapping:'}</span>
              {r.layers.map((layer) => {
                const curVal = effectiveOverrides[layer.name] ?? 'auto';
                return (
                  <label key={layer.name} className={`ailaser-layer-chip ${layer.effectiveRole}`} title={`${layer.name} (${layer.entityCount})`}>
                    <span className="ailaser-layer-name">
                      {!layer.visible ? '◌ ' : ''}
                      {layer.name} <span className="bfs-dim">({layer.entityCount})</span>
                    </span>
                    <select
                      aria-label={`${da ? 'Rolle for lag' : 'Role for layer'} ${layer.name}`}
                      data-testid={`ailaser-layer-role-${layer.name}`}
                      value={curVal}
                      onChange={(e) => {
                        const v = e.target.value as AiLaserLayerOverride;
                        api.setFields({ [`${LAYER_FIELD_PREFIX}${layer.name}`]: v === 'auto' ? undefined : v });
                      }}
                    >
                      <option value="auto">
                        {da ? 'Auto' : 'Auto'} ({layer.autoRole.toUpperCase()})
                      </option>
                      <option value="cut">CUT</option>
                      <option value="score">SCORE</option>
                      <option value="engrave">ENGRAVE</option>
                      <option value="ignore">{da ? 'Ignorér' : 'Ignore'}</option>
                    </select>
                  </label>
                );
              })}
            </div>
          )}

          {(r.notes.length > 0 || warnList.length > 0) && (
            <ul className="laser-notes ailaser-chg-notes" data-testid="ailaser-notes">
              {warnList.length > 0 && (
                <li>
                  {noteButton(
                    'warn',
                    'warning',
                    da
                      ? `⚠ ${plural(counts.warning, '', '', 'sted kræver', 'steder kræver', true)} opmærksomhed (se advarsler)`
                      : `⚠ ${plural(counts.warning, 'spot needs', 'spots need', '', '', false)} attention (see warnings)`,
                    warnList,
                  )}
                </li>
              )}
              {r.notes.map((n, i) => {
                const link = r.noteLinks[i];
                const list = groups.byNote[i] ?? [];
                return <li key={i}>{link && list.length > 0 ? noteButton(`n${i}`, link.kind, `✓ ${n}`, list) : `✓ ${n}`}</li>;
              })}
            </ul>
          )}

          <span className="ailaser-sr-only" role="status" aria-live="polite" data-testid="ailaser-chg-status">
            {focusHere
              ? `${da ? 'Viser' : 'Showing'} ${focusHere.idx + 1} / ${focusList(focusHere.key).length}${groups.capped.has(focusHere.key) ? '+' : ''}: ${da ? CHANGE_LABELS[focusHere.change.kind].da : CHANGE_LABELS[focusHere.change.kind].en}`
              : ''}
          </span>
        </div>
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [da, fit, options.layerRoles, showChanges, hiddenKinds, smoothedTouched, focus],
  );

  const operation = useMemo<BatchOperation<AiLaserItemResult>>(
    () => ({
      id: 'ai-to-laser',
      title: da ? 'AI → Laser Studio (Illustrator til laserskæring)' : 'AI → Laser Studio (Illustrator to Laser Cut)',
      subtitle: da
        ? 'Omdan komplekse .ai-, .svg- eller .pdf-filer til 100 % laserklare CUT/SCORE/ENGRAVE-filer uden detaljetab.'
        : 'Convert complex .ai, .svg, or .pdf files into 100% laser-ready CUT / SCORE / ENGRAVE files without losing detail.',
      emptyHint: (
        <>
          {da ? (
            <>
              Træk én eller flere <b>.ai</b>-filer (eller <b>.svg / .pdf / .dxf</b>) herind — eller klik <b>+ Tilføj filer…</b> for automatisk
              analyse, brobygning af øer, lukning af gab, bue-optimering og 1-klik DXF/SVG-eksport.
            </>
          ) : (
            <>
              Drop one or more Adobe Illustrator <b>.ai</b> files (or <b>.svg / .pdf / .dxf</b>) here — or click <b>+ Add Files…</b> for automatic
              cleanup, island bridging, micro-gap closing, smooth arc fitting, and 1-click DXF/SVG export.
            </>
          )}
        </>
      ),
      accept: '.ai,.svg,.pdf,.dxf,.dwg',
      acceptLabel: '.AI · .SVG · .PDF · .DXF · .DWG',
      outputExt: options.outputFormat === 'svg' ? '.svg' : '.dxf',
      defaultSuffix: '_laser',
      downloadOnly: true,
      directSingleFileDownload: true,
      quietAddSuccess: true,
      previewZoomPan: true,
      previewResetKey: `${fit}:${fitNonce}`,
      // Esc first clears a highlighted spot (and its zoom) before it leaves full-screen or closes the studio.
      onEscape: () => {
        if (!focus || focus.res.deref() !== shownResRef.current) return false;
        setFocus(null);
        lastApiRef.current?.resetPreview?.();
        return true;
      },
      getPreviewSize: (item) => {
        if (!item.result) return null;
        const r = item.result.res;
        const bb = (fit === 'cut' ? r.preview.cutBBox : null) ?? r.preview.bbox;
        if (!bb) return null;
        const w = Math.max(bb.maxX - bb.minX, 1e-6);
        const h = Math.max(bb.maxY - bb.minY, 1e-6);
        const pad = Math.max(w, h) * 0.04;
        return { width: w + pad * 2, height: h + pad * 2 };
      },
      configKey,
      outputKey,
      rules: [
        {
          id: RULE_SKIP_HIDDEN,
          label: da ? 'Ignorér skjulte Illustrator-lag' : 'Ignore hidden Illustrator layers',
          description: da
            ? 'Udelader lag der er slukket/frosset i .ai-filen (skitser, referencer).'
            : 'Skips layers that are hidden or frozen in the .ai file (sketches, references).',
          defaultOn: options.ignoreHiddenLayers,
        },
        {
          id: RULE_MERGE_OVERLAPS,
          label: da ? 'Saml overlappende snit (Boolean Union)' : 'Merge overlapping cuts (Boolean Union)',
          description: da
            ? 'Sammensmelter krydsende lukkede CUT-konturer så laseren ikke skærer emnet i stykker.'
            : 'Fuses crossing closed CUT contours so the laser never slices through the part.',
          defaultOn: options.mergeOverlappingCuts !== 'off',
        },
        {
          id: RULE_BRIDGE_ISLANDS,
          label: da ? 'Automatiske stensil-broer på løse øer' : 'Auto stencil bridges on floating islands',
          description: da
            ? 'Holder indre øer (dybde ≥ 2) fast i pladen med rene stensil-broer så intet falder ud.'
            : 'Connects floating inner islands (depth >= 2) to the surrounding body with clean tabs so nothing drops out.',
          defaultOn: options.floatingIslands !== 'warn',
        },
        {
          id: RULE_FIT_ARCS,
          label: da ? 'Tilpas glatte laser-buer (R12-klar)' : 'Fit smooth laser arcs (R12-ready)',
          description: da
            ? 'Konverterer tunge splines til glatte tangent-buer inden for tolerance (0,03 mm) for jævn laserskæring.'
            : 'Converts heavy splines to smooth tangent circular arcs within tolerance (0.03 mm) for smooth laser motion.',
          defaultOn: options.curveMode === 'fit-arcs',
        },
      ],
      process,
      columns,
      itemVerb: da ? 'klargjort' : 'prepared',
      canSave: (item) => Boolean(item.result && item.result.res.allEntities.length > 0),
      onRemoveItems: (ids) => {
        for (const id of ids) parsedCache.current.delete(id);
      },
      renderPreview: (item, side, _api, viewport) =>
        item.result ? (
          <AiLaserPreviewSvg
            result={item.result.res}
            side={side}
            fit={fit}
            viewport={viewport}
            da={da}
            changes={changeViewFor(item.result.res)}
          />
        ) : null,
      renderDetails,
      buildOutput: (item) => {
        if (!item.result || item.result.res.allEntities.length === 0) return null;
        const baseName = item.fileName.replace(/\.[^.]+$/, '') || 'laser_ready';
        const out = writeAiLaserOutput(item.result.res, baseName, options.outputFormat);
        return { fileName: `${baseName}${out.ext}`, bytes: out.bytes, mimeType: out.mimeType };
      },
      reportFields: (item): Record<string, string | number> => {
        if (!item.result) return {};
        const s = item.result.res.stats;
        return {
          ready: item.result.res.ready ? 'yes' : 'no',
          cut: s.cutCount,
          score: s.scoreCount,
          engrave: s.engraveCount,
          openCutsBefore: s.openCutsBefore,
          openCutsAfter: s.openCutsAfter,
          crossingsBefore: s.crossingsBefore,
          crossingsAfter: s.crossingsAfter,
          selfIntersectionsAfter: s.selfIntersectionsAfter,
          islandsBefore: s.floatingIslandsBefore,
          islandsBridged: s.islandsBridged,
          arcsFitted: s.arcsFitted,
          widthMm: s.widthMm,
          heightMm: s.heightMm,
        };
      },
      reportMeta: () => ({ options }),
      applyToDrawing: {
        label: da ? 'Anvend på tegning' : 'Apply to Drawing',
        allowUploadedFiles: true,
        canApply: (item) => Boolean(item.result && item.result.res.allEntities.length > 0),
        apply: (item) => {
          if (!item.result) return;
          const r = item.result.res;
          const s = r.stats;
          const scopeIds =
            item.source.kind === 'custom' ? (item.source.data as DrawingSourceData).scopeIds : null;
          const append = item.source.kind !== 'custom';
          const summary = da
            ? `AILASER: Klargjorde ${plural(s.cutCount, 'skærekontur', 'skærekonturer', 'skærekontur', 'skærekonturer', true)}, ${plural(s.scoreCount, 'ridsebane', 'ridsebaner', 'ridsebane', 'ridsebaner', true)} og ${plural(s.engraveCount, 'graveringsbane', 'graveringsbaner', 'graveringsbane', 'graveringsbaner', true)} (${plural(s.islandsBridged, 'bridged island', 'bridged islands', 'brobygget ø', 'brobyggede øer', true)}, ${plural(s.arcsFitted, 'arc fitted', 'arcs fitted', 'bue tilpasset', 'buer tilpasset', true)}). Fortryd med Ctrl+Z.`
            : `AILASER: Prepared ${plural(s.cutCount, 'cut contour', 'cut contours', 'skærekontur', 'skærekonturer', false)}, ${plural(s.scoreCount, 'score path', 'score paths', 'ridsebane', 'ridsebaner', false)}, and ${plural(s.engraveCount, 'engrave path', 'engrave paths', 'graveringsbane', 'graveringsbaner', false)} (${plural(s.islandsBridged, 'bridged island', 'bridged islands', 'brobygget ø', 'brobyggede øer', false)}, ${plural(s.arcsFitted, 'arc fitted', 'arcs fitted', 'bue tilpasset', 'buer tilpasset', false)}). Undo with Ctrl+Z.`;
          onApplyDoc(
            (d) => applyAiLaserToDocument(d, r, { scopeIds: scopeIds ? new Set(scopeIds) : null, append }),
            summary,
          );
        },
      },
      settingsPanel: (
        <div className="laser-settings ailaser-settings" data-testid="ailaser-settings">
          <div className="laser-settings-row ailaser-settings-row">
            <label>
              {da ? 'Forudindstilling' : 'Preset'}{' '}
              <select
                data-testid="ailaser-preset"
                value={options.preset}
                onChange={(e) => selectPreset(e.target.value as AiLaserPresetId)}
              >
                {AI_LASER_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {da ? p.labelDa : p.labelEn}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {da ? 'Eksportformat' : 'Output format'}{' '}
              <select
                data-testid="ailaser-format"
                value={options.outputFormat}
                onChange={(e) => patchOptions({ outputFormat: e.target.value as AiLaserOutputFormat })}
              >
                <option value="dxf-r12">{da ? 'DXF R12 (universel laser)' : 'DXF R12 (Universal laser)'}</option>
                <option value="dxf-r2000">{da ? 'DXF R2000 (eksakte splines)' : 'DXF R2000 (Exact splines)'}</option>
                <option value="svg">{da ? 'SVG 1:1 mm (LightBurn / Glowforge)' : 'SVG 1:1 mm (LightBurn / Glowforge)'}</option>
              </select>
            </label>
            <label title={da ? 'Valgfri målbredde i mm (tom = behold 1:1 original størrelse)' : 'Optional target physical width in mm (blank = keep exact 1:1 original scale)'}>
              {da ? 'Målbredde' : 'Target width'}{' '}
              <input
                type="number"
                className="laser-short ailaser-num"
                min={1}
                max={10000}
                step={1}
                placeholder="1:1"
                data-testid="ailaser-target-width"
                defaultValue={options.targetWidthMm ?? ''}
                key={`tw-${options.preset}`}
                onKeyDown={blurOnEnter}
                onBlur={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    if (options.targetWidthMm !== null) patchOptions({ targetWidthMm: null });
                    return;
                  }
                  const v = Number(raw);
                  if (Number.isFinite(v) && v >= 1 && v <= 10000) patchOptions({ targetWidthMm: v });
                  else e.target.value = options.targetWidthMm ? String(options.targetWidthMm) : '';
                }}
              />{' '}
              mm
            </label>
            <label title={da ? 'Luk automatisk mikrogab op til denne afstand (mm)' : 'Auto-close near-closed contours with start/end gap <= value (mm)'}>
              {da ? 'Luk gab ≤' : 'Close gaps ≤'}{' '}
              <input
                type="number"
                className="laser-short ailaser-num"
                min={0}
                max={5}
                step={0.05}
                data-testid="ailaser-close-gap"
                defaultValue={options.closeMicroGapMm}
                key={`gap-${options.preset}`}
                onKeyDown={blurOnEnter}
                onBlur={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0 && v <= 5) patchOptions({ closeMicroGapMm: v });
                  else e.target.value = String(options.closeMicroGapMm);
                }}
              />{' '}
              mm
            </label>
            <label>
              {da ? 'Kurver' : 'Curves'}{' '}
              <select
                data-testid="ailaser-curve-mode"
                value={options.curveMode}
                onChange={(e) => patchOptions({ curveMode: e.target.value as AiLaserCurveMode })}
              >
                <option value="fit-arcs">{da ? 'Tilpas glatte laser-buer' : 'Fit smooth laser arcs'}</option>
                <option value="exact">{da ? 'Behold eksakte splines' : 'Keep exact splines'}</option>
              </select>
            </label>
            <label title={da ? 'Maksimal kurveafvigelse i mm (standard 0,03 mm = intet synligt detaljetab)' : 'Max chordal error in mm (default 0.03 mm = zero visible detail loss)'}>
              {da ? 'Tol' : 'Tol'}{' '}
              <input
                type="number"
                className="laser-short ailaser-num"
                min={0.005}
                max={0.25}
                step={0.005}
                data-testid="ailaser-curve-tol"
                defaultValue={options.curveToleranceMm}
                key={`ct-${options.preset}`}
                onKeyDown={blurOnEnter}
                onBlur={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0.005 && v <= 0.25) patchOptions({ curveToleranceMm: v });
                  else e.target.value = String(options.curveToleranceMm);
                }}
              />{' '}
              mm
            </label>
          </div>

          <div className="laser-settings-row ailaser-settings-row">
            <label>
              {da ? 'Interne åbne' : 'Internal open'}{' '}
              <select
                data-testid="ailaser-open-inside"
                value={options.openInsideAction}
                onChange={(e) => patchOptions({ openInsideAction: e.target.value as AiLaserOpenAction })}
              >
                <option value="score">{da ? 'Flyt til SCORE (bevar detaljer)' : 'Route to SCORE (preserve detail)'}</option>
                <option value="engrave">{da ? 'Flyt til ENGRAVE' : 'Route to ENGRAVE'}</option>
                <option value="expand-slot">{da ? 'Udvid til skæreslidse (CUT)' : 'Expand to cut slot (CUT)'}</option>
                <option value="keep-cut">{da ? 'Behold på CUT' : 'Keep on CUT'}</option>
                <option value="ignore">{da ? 'Ignorér' : 'Ignore'}</option>
              </select>
            </label>
            <label>
              {da ? 'Overlap' : 'Overlaps'}{' '}
              <select
                data-testid="ailaser-merge-overlaps"
                value={options.mergeOverlappingCuts}
                onChange={(e) => patchOptions({ mergeOverlappingCuts: e.target.value as AiLaserMergeMode })}
              >
                <option value="all-cut">{da ? 'Saml alle CUT-lag (Union)' : 'Merge all CUT layers (Union)'}</option>
                <option value="same-layer">{da ? 'Kun inden for samme lag' : 'Same layer only'}</option>
                <option value="off">{da ? 'Fra (advar kun)' : 'Off (warn only)'}</option>
              </select>
            </label>
            <label>
              {da ? 'Løse øer' : 'Islands'}{' '}
              <select
                data-testid="ailaser-islands"
                value={options.floatingIslands}
                onChange={(e) => patchOptions({ floatingIslands: e.target.value as AiLaserIslandMode })}
              >
                <option value="bridge">{da ? 'Auto stensil-broer (tabs)' : 'Auto stencil bridges (tabs)'}</option>
                <option value="to-score">{da ? 'Flyt øer til SCORE' : 'Move islands to SCORE'}</option>
                <option value="to-engrave">{da ? 'Flyt øer til ENGRAVE' : 'Move islands to ENGRAVE'}</option>
                <option value="warn">{da ? 'Advar kun' : 'Warn only'}</option>
              </select>
            </label>
            {options.floatingIslands === 'bridge' && (
              <>
                <label>
                  {da ? 'Bro' : 'Bridge'}{' '}
                  <input
                    type="number"
                    className="laser-short ailaser-num"
                    min={0.5}
                    max={15}
                    step={0.25}
                    data-testid="ailaser-bridge-width"
                    defaultValue={options.bridgeWidthMm}
                    key={`bw-${options.preset}`}
                    onKeyDown={blurOnEnter}
                    onBlur={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v) && v >= 0.5 && v <= 15) patchOptions({ bridgeWidthMm: v });
                      else e.target.value = String(options.bridgeWidthMm);
                    }}
                  />{' '}
                  mm
                </label>
                <label>
                  {da ? 'Antal' : 'Count'}{' '}
                  <select
                    data-testid="ailaser-bridge-count"
                    value={String(options.bridgeCount)}
                    onChange={(e) => patchOptions({ bridgeCount: e.target.value === '1' ? 1 : 2 })}
                  >
                    <option value="1">1</option>
                    <option value="2">2</option>
                  </select>
                </label>
              </>
            )}
            <span className="laser-sep" aria-hidden="true" />
            <label className="laser-rule">
              <input
                type="checkbox"
                data-testid="ailaser-ignore-hidden"
                checked={options.ignoreHiddenLayers}
                onChange={(e) => patchOptions({ ignoreHiddenLayers: e.target.checked })}
              />
              <span>{da ? 'Ignorér skjulte lag' : 'Ignore hidden layers'}</span>
            </label>
            <label className="laser-rule">
              <input
                type="checkbox"
                data-testid="ailaser-remove-dups"
                checked={options.removeDuplicates}
                onChange={(e) => patchOptions({ removeDuplicates: e.target.checked })}
              />
              <span>{da ? 'Fjern dubletter' : 'Remove duplicates'}</span>
            </label>
            <label className="laser-rule">
              <input
                type="checkbox"
                data-testid="ailaser-repair-self"
                checked={options.repairSelfIntersections}
                onChange={(e) => patchOptions({ repairSelfIntersections: e.target.checked })}
              />
              <span>{da ? 'Ret selvskæring' : 'Repair self-X'}</span>
            </label>
            <label className="laser-rule">
              <input
                type="checkbox"
                data-testid="ailaser-inside-first"
                checked={options.insideFirstOrder}
                onChange={(e) => patchOptions({ insideFirstOrder: e.target.checked })}
              />
              <span>{da ? 'Huller først' : 'Holes first'}</span>
            </label>
          </div>
        </div>
      ),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [configKey, outputKey, columns, process, renderDetails, options, fit, fitNonce, da, showChanges, hiddenKinds, smoothedTouched, focus],
  );

  return (
    <BatchFileStudio<AiLaserItemResult>
      operation={operation}
      onSelectionChange={onSelectionChange}
      initialSources={initialSources}
      uiLang={uiLang}
      onClose={onClose}
      onDownload={onDownload}
      onLog={onLog}
    />
  );
}
