import { isoCutNotice } from '@core/isoLinkText';
import { usePanelState } from './panelUndo';
import { clearLaserHealPrefs, laserHealPrefsToJson, loadLaserHealPrefs, saveLaserHealPrefs } from '../libs/laser/laserHealPrefs';
/**
 * AILASER — "AI → Laser Studio": transform complex Adobe Illustrator (.ai), SVG, PDF, or
 * active Desk2D drawings into multi-layer DXF/SVG files (CUT / SCORE / ENGRAVE).
 * Review the proposed changes before applying or exporting. Built on the shared BatchFileStudio (single file or batch).
 */
import { useFillPrompt } from './FillChoice';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getLayer, type AppLanguage, type CadDocument } from '@core/index';
import {
  BatchFileStudio,
  type BatchColumn,
  type BatchItemApi,
  type BatchOperation,
  type BatchPreviewViewport,
  type BatchProcessContext,
} from './batch/BatchFileStudio';
import { checkCutPathsAsync, prepareAiForLaserAsync } from '../libs/laser/aiLaserAsync';
import { baseBatchReportRow, batchItemOutputName, createBatchItem, type BatchItem, type BatchSource } from '../libs/batch/batchModel';
import { parseExternalCadFileForNesting } from './nestingFileLoader';
import { readerUnitsMessage } from '../libs/dxf/unitsText';
import {
  AI_LASER_PRESETS,
  aiLaserSmallHoleWarning,
  getAiLaserPreset,
  writeAiLaserOutput,
  type AiLaserCurveMode,
  type AiLaserIslandMode,
  type AiLaserLayerOverride,
  type AiLaserMergeMode,
  type AiLaserOpenAction,
  type AiLaserOptions,
  type AiLaserOutputFormat,
  type AiLaserPresetId,
  type AiLaserProgress,
  type AiLaserResult,
  type AiLaserRole,
  AI_LASER_CHANGE_KINDS,
  type AiLaserChange,
  type AiLaserChangeKind,
} from '../libs/laser/aiToLaser';
import { useUiI18n } from './UiLanguageContext';
import { LayerRoleButtons } from './LaserLayerRoleButtons';
import { LC_STUDIO, lcText } from '../libs/laser/laserCleanText';
import type { LaserLayerChoice } from '../libs/laser/laserCleanup';
import { CommitNumberInput } from './NumberInput';
import { trFmt } from '@core/i18n';
import { aiLaserApplySummary, plural } from './aiLaserSummary';
import { sheetThicknessMm, type CutPathCheck } from '../libs/laser/cutPathCheck';
import { type AiLaserTextResult, aiLaserLeftOutCount, applyAiLaserKeepingLeftOut } from '../libs/laser/aiLaserText';
import { AiLaserLeftOutPanel, aiLaserKeptSummary, engraveTextFieldPatch, engraveTextLayersFrom } from './AiLaserLeftOut';
import {
  applyLaserHealPlan,
  createLaserHealPlan,
  laserHealFindings,
  laserHealRepaired,
  laserHealRecommended,
  LASER_HEAL_KERF_MAX_MM,
  LASER_HEAL_KERF_MIN_MM,
  LASER_HEAL_RANGES,
  LASER_HEAL_RULE_IDS,
  LASER_HEAL_RULE_SPOTS,
  resetLaserHealValues,
  setLaserHealKerf,
  setLaserHealRuleOn,
  setLaserHealValue,
  syncLaserHealPlanToOptions,
  type LaserHealPlan,
  type LaserHealRuleId,
} from '../libs/laser/laserHeal';
import {
  kerfSourceEntityIds,
  laserKerfUsedText,
  refreshStaleKerfToolpaths,
  staleKerfFileText,
  staleKerfRefreshLabel,
  staleKerfRefreshedLog,
  substituteKerfToolpaths,
} from '../libs/cam/kerfCutFile';

interface AiLaserItemResult {
  res: AiLaserTextResult;
  /**
   * Laser-Heal plan counts per rule: for a rule that is on for this file, what the result really does; for a rule
   * that is off, what it would find (all-on analysis at "Your value") — so the plan never contradicts Apply.
   */
  findings: Record<LaserHealRuleId, number>;
  /** Rules effectively on for this file (the plan's tick, unless a per-file exception turns it off). */
  on: Record<LaserHealRuleId, boolean>;
  /** What the result actually repairs per rule (loose islands that could not be bridged are not "repaired"). */
  repaired: Record<LaserHealRuleId, number>;
  /** The file as it is, by the rules the Pre-Export Check uses too (open ends, small gaps, double paths). */
  check: CutPathCheck;
  /** CNC / CAM kerf toolpaths cut instead of their outlines (ailaser-kerfbaner): Apply replaces both. */
  kerf?: { consumedIds: string[]; used: number };
}

// The engine puts the safety warning first. Reader warnings may precede it in the batch row.
function engravingWarning(r?: AiLaserResult | null): string | undefined {
  return r?.engravingCheck === 'risk' || r?.engravingCheck === 'unchecked' ? r.warnings[0] : undefined;
}

// A successful deletion has no export geometry. Only a drawing row has originals to remove.
function removesOnlyDust(res: AiLaserResult): boolean {
  return res.allEntities.length === 0 && res.stats.dustRemoved > 0 && res.stats.dustRemoved === res.stats.inputEntities;
}

interface DrawingSourceData {
  doc: CadDocument;
  scopeIds: string[] | null;
}

export interface AiToLaserDialogProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  uiLang: AppLanguage;
  /** `opts.notice`: the studio closes after this Apply (one file), so the App confirms it on the canvas. */
  onApplyDoc: (updater: (d: CadDocument) => CadDocument, logMsg: string, opts?: { notice?: boolean }) => void;
  onDownload: (blob: Blob, fileName: string) => void;
  onLog: (msg: string) => void;
  onClose: () => void;
  /** Studio stepped aside after Apply (other files still open) — the App releases its modal lock meanwhile. */
  onPeekChange?: (peeking: boolean) => void;
  /** App's park state (see `onPeekChange`); false again brings the studio back. */
  peeking?: boolean;
  /** Load the open drawing straight away, also in Laser-Heal (the user chose it, e.g. in the Pre-Export Check). */
  loadDrawing?: boolean;
  /** A message from the App shown inside the studio (see BatchFileStudio `notice`). */
  notice?: { id: number; text: string; resetApplied?: boolean } | null;
  /** Drawing Undo / Redo, so Ctrl+Z / Ctrl+Y work inside the studio after an Apply. */
  onUndo?: () => void;
  onRedo?: () => void;
  /**
   * Show the Laser-Heal action plan (F-002), a Preview feature: only with Settings → Show Preview / Experimental
   * Features on. Off: the Core Illustrator → Laser Studio without the plan, its rules or its Apply button.
   */
  laserHeal?: boolean;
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
        {kind === 'unchanged' ? (
          // Unchanged paths keep their role colour: cut, score and engrave.
          <>
            <path className="ailaser-chg-unchanged" data-role="cut" stroke={ROLE_COLORS.cut} d="M1 6H7" />
            <path className="ailaser-chg-unchanged" data-role="score" stroke={ROLE_COLORS.score} d="M8 6H14" />
            <path className="ailaser-chg-unchanged" data-role="engrave" stroke={ROLE_COLORS.engrave} d="M15 6H21" />
          </>
        ) : (
          <path className={`ailaser-chg-path k-${kind}`} d="M1 6H12" />
        )}
        {kind !== 'unchanged' && kind !== 'smoothed' && <g transform="translate(0,12) scale(1,-1)">{changeMarker(kind, 17, 6, 3.6, 'g', false)}</g>}
      </g>
    </svg>
  );
}

/** Change items grouped once per result (never in the render loop). */
interface ChangeGroups {
  byKind: Record<AiLaserChangeKind, AiLaserChange[]>;
  byNote: AiLaserChange[][];
  /** Laser-Heal plan rows: the spots each rule changed in this result. */
  byHeal: Record<LaserHealRuleId, AiLaserChange[]>;
  /** Per summary key (`warn`, `n<i>`, `h:<rule>`): more spots exist than were kept (shown as "n+"). */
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
  const byHeal = Object.fromEntries(
    LASER_HEAL_RULE_IDS.map((id) => {
      const spots = LASER_HEAL_RULE_SPOTS[id];
      if (spots.some((sp) => sp.subs.some((sub) => cappedKeys.has(`${sp.kind}:${sub}`)))) capped.add(`h:${id}`);
      return [id, spots.flatMap((sp) => byKind[sp.kind].filter((c) => sp.subs.includes(c.sub)))];
    }),
  ) as Record<LaserHealRuleId, AiLaserChange[]>;
  const groups = { byKind, byNote, byHeal, capped };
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
  const { tr } = useUiI18n();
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
    return <div className="bfs-preview-empty bfs-dim">{tr("Nothing to draw.")}</div>;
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
      ? tr("Original Illustrator artwork")
      : tr("Laser-ready geometry (CUT / SCORE / ENGRAVE)");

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
      aria-label={overlayOn ? `${label} — ${tr("changes highlighted")}` : label}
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
/** .ai, SVG, PDF and EPS artwork: a default layer name (`Layer 1`) is no real name there (ailaser-ukendt-lag-01). */
const ARTWORK_FILE_RE = /\.(ai|svgz?|pdf|eps)$/i;
/** Layers whose name says nothing and that still wait for Cut, Engrave or Leave out (ailaser-ukendt-lag-01). */
const unknownLayerNames = (r: AiLaserResult | undefined | null): string[] => (r ? r.layers.filter((l) => l.unknown).map((l) => l.name) : []);
/** Laser Clean's choice for an unknown layer → the layer role Laser Studio keeps for it. */
const CHOICE_ROLE: Record<LaserLayerChoice | 'remove', AiLaserLayerOverride> = { cut: 'cut', engrave: 'engrave', remove: 'ignore' };
const RULE_SKIP_HIDDEN = 'ignoreHiddenLayers';
const RULE_MERGE_OVERLAPS = 'mergeOverlaps';
const RULE_BRIDGE_ISLANDS = 'bridgeIslands';
const RULE_FIT_ARCS = 'fitArcs';

function extractLayerOverrides(
  base: Record<string, AiLaserLayerOverride>,
  fields: Record<string, string>,
  doc: CadDocument,
): Record<string, AiLaserLayerOverride> {
  const out: Record<string, AiLaserLayerOverride> = { ...base };
  // A batch choice for an unknown name in another file must not enable a non-plotting layer here.
  for (const name of Object.keys(base)) {
    if (getLayer(doc, name)?.printable === false) delete out[name];
  }
  for (const [k, v] of Object.entries(fields)) {
    if (!k.startsWith(LAYER_FIELD_PREFIX)) continue;
    const layerName = k.slice(LAYER_FIELD_PREFIX.length);
    if (v === 'auto' || v === 'cut' || v === 'score' || v === 'engrave' || v === 'ignore') {
      out[layerName] = v;
    }
  }
  return out;
}

/** Decimal separator of the UI language, so fields, plan, summary and size all use one mark (UX test R1). */
function decimalSeparatorFor(lang: AppLanguage): string {
  try {
    return (1.5).toLocaleString(lang === 'no' ? 'nb' : lang).charAt(1) === ',' ? ',' : '.';
  } catch {
    return '.';
  }
}
/** Number → text with the UI decimal mark. */
const fmtDec = (v: number, sep: string): string => (sep === ',' ? String(v).replace('.', ',') : String(v));
/** Decimal numbers inside an engine summary line → UI decimal mark ("0.3 mm" → "0,3 mm"). */
const localizeDecimals = (text: string, sep: string): string => (sep === ',' ? text.replace(/(\d)\.(\d)/g, '$1,$2') : text);
/** Typed number with either mark ("0,3" or "0.3"); NaN when not a plain number. */
const parseDec = (text: string): number => {
  const t = text.trim().replace(',', '.');
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN;
};

export function AiToLaserDialog(props: AiToLaserDialogProps): React.ReactElement {
  const { tr } = useUiI18n();
  const { doc, selectedIds, uiLang, onDownload, onLog, onClose } = props;
  // Always the latest callbacks / drawing: the operation object is memoised, and a stale `onApplyDoc` would write
  // into the tab that was active when the studio opened (council R1).
  const onApplyDocRef = useRef(props.onApplyDoc);
  onApplyDocRef.current = props.onApplyDoc;
  const docRef = useRef(doc);
  docRef.current = doc;
  /**
   * "Current drawing" rows applied → their snapshot, the drawing right after their Apply, and whether that Apply is
   * undone. Applied (not undone): the changed drawing is expected, not stale. Reconciled on every render, not only
   * while the row is selected (council R2); Redo (the drawing is the post-Apply content again) makes it applied
   * again instead of stale (council R3).
   */
  const appliedDrawingRows = useRef(new Map<string, { snap: readonly unknown[]; after: readonly unknown[] | null; undone: boolean }>());
  // laser-heal-ux-01: the drawing tab that held the applied results was closed — nothing counts as applied any more.
  const resetNoticeId = props.notice?.resetApplied ? props.notice.id : null;
  const seenResetRef = useRef<number | null>(null);
  if (resetNoticeId !== null && seenResetRef.current !== resetNoticeId) {
    seenResetRef.current = resetNoticeId;
    appliedDrawingRows.current.clear();
  }
  for (const row of appliedDrawingRows.current.values()) {
    if (row.after === null) {
      // The Apply has not reached the drawing yet (a render can come first): only its arrival sets `after`.
      if (row.snap !== doc.entities) row.after = doc.entities;
    } else if (row.snap === doc.entities) row.undone = true;
    else if (row.after === doc.entities) row.undone = false;
  }
  /**
   * A "Current drawing" / "Selection" row holds the drawing as it was when the studio opened. Once the drawing has
   * changed (another file applied, edits while the studio stepped aside, another tab), applying that old copy would
   * throw the changes away — so it is blocked with an explanation (council R1).
   */
  const sourceIsStale = (item: BatchItem<AiLaserItemResult>): boolean => {
    if (item.source.kind !== 'custom') return false;
    const snap = (item.source.data as DrawingSourceData).doc.entities;
    if (snap === docRef.current.entities) return false;
    const row = appliedDrawingRows.current.get(item.id);
    return !(row && !row.undone);
  };
  const da = uiLang === 'da';
  const decSep = useMemo(() => decimalSeparatorFor(uiLang), [uiLang]);
  // Laser-Heal is a Preview feature: in Core the studio keeps its own settings and Apply button (bank-f-002-03).
  const heal = props.laserHeal === true;
  const healRef = useRef(heal);
  healRef.current = heal;

  // laser-heal-ux-01: Laser-Heal starts from the choices remembered on this computer (broken or old → defaults).
  const [remembered] = useState(() => (heal ? loadLaserHealPrefs() : null));
  const [options, setOptions] = usePanelState<AiLaserOptions>(() => remembered?.options ?? getAiLaserPreset('auto'));
  // Laser-Heal plan (F-002): owns the clean-up rules; `options` keeps everything else. A panel value like
  // `options`, so one Ctrl+Z inside the studio undoes a preset (which sets both) as one step.
  const [plan, setPlan] = usePanelState<LaserHealPlan>(() => remembered?.plan ?? createLaserHealPlan());
  const healDefaultJson = useMemo(() => laserHealPrefsToJson(getAiLaserPreset('auto'), createLaserHealPlan()), []);
  const healIsDefault = laserHealPrefsToJson(options, plan) === healDefaultJson;
  useEffect(() => {
    if (!heal) return;
    if (healIsDefault) clearLaserHealPrefs();
    else saveLaserHealPrefs(options, plan);
  }, [heal, healIsDefault, options, plan]);
  const planOptions = useMemo(() => (heal ? applyLaserHealPlan(options, plan) : options), [heal, options, plan]);
  // Shown under the plan when a typed value is out of range (it is not taken; the old value stays).
  const [rangeNote, setRangeNote] = useState<string | null>(null);
  const [fit, setFitState] = useState<PreviewFit>('full');
  // Bumped on every Fit click so "Fit full" also resets zoom when it is already the active mode.
  const [fitNonce, setFitNonce] = useState(0);
  // "Show changes" overlay: on by default so Before vs After differences are visible at a glance (D2D-20261211-D8798D).
  const [showChanges, setShowChanges] = useState(true);
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<AiLaserChangeKind>>(DEFAULT_HIDDEN_KINDS);
  // Smoothed paths start hidden — except on a file where smoothing is the ONLY geometry change (else After looks
  // unchanged, the original complaint), until the user toggles that chip on this file.
  const [smoothedTouched, setSmoothedTouched] = usePanelState(false);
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
  const [focus, setFocus] = useState<{ res: WeakRef<AiLaserResult>; key: string; idx: number; count: number; change: AiLaserChange } | null>(null);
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
    setFocus({ res: new WeakRef(res), key, idx, count: list.length, change: { kind: c.kind, sub: c.sub, at: c.at, bbox: c.bbox } });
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
  const { askFill, fillDialog } = useFillPrompt(true);
  const parsedCache = useRef(new Map<string, { doc: CadDocument; warnings: string[] }>());

  const patchOptions = (patch: Partial<AiLaserOptions>) => setOptions((prev) => ({ ...prev, ...patch }));
  /** Cut / Engrave / Leave out for an unknown layer: for every file in the list, like Laser Clean (one Ctrl+Z undoes it). */
  const chooseUnknownLayer = useCallback((name: string, choice: LaserLayerChoice | 'remove') => {
    setOptions((prev) => ({ ...prev, layerRoles: { ...prev.layerRoles, [name]: CHOICE_ROLE[choice] } }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const selectPreset = (id: AiLaserPresetId) => {
    const preset = getAiLaserPreset(id);
    // The sheet thickness belongs to the material, not to the preset: keep it.
    // ... and so do the layer choices: they belong to the drawing (an unknown layer chosen once stays chosen).
    setOptions((prev) => ({ ...preset, sheetThicknessMm: prev.sheetThicknessMm, layerRoles: prev.layerRoles }));
    setPlan((p) => syncLaserHealPlanToOptions(p, preset));
  };
  /** Back to the recommended settings (one Ctrl+Z step); the sheet thickness stays with the material. */
  const resetToDefaultSettings = () => {
    setOptions((prev) => ({ ...getAiLaserPreset('auto'), sheetThicknessMm: prev.sheetThicknessMm, layerRoles: prev.layerRoles, targetWidthMm: prev.targetWidthMm }));
    setPlan(createLaserHealPlan());
  };
  // Thickness already set in the drawing (Properties › Cut list): shown as the default in the field.
  const drawingThicknessMm = useMemo(() => sheetThicknessMm(doc), [doc]);

  // Load current drawing (or current selection when noun-first) as Row 1 when non-empty
  const initialSources = useMemo<BatchSource[]>(() => {
    if (doc.entities.length === 0) return [];
    const scope = selectedIds.size > 0 ? [...selectedIds].filter((id) => doc.entities.some((e) => e.id === id)) : null;
    if (scope?.length === 0) return []; // A stale selection must never expand to the whole drawing.
    const label =
      scope && scope.length > 0
        ? trFmt("Selection ({v0}) — {v1}", { v0: scope.length, v1: doc.name }, uiLang)
        : trFmt("Current drawing — {v0}", { v0: doc.name }, uiLang);
    // The saved file is named after the drawing, never after the list's »Current drawing — …« (laser-keep-felt-01).
    return [{ kind: 'custom', label, outputName: `${doc.name || 'Drawing1'}.dxf`, data: { doc, scopeIds: scope && scope.length > 0 ? scope : null } satisfies DrawingSourceData }];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ailaser-kerfbaner: out-of-date CNC / CAM kerf toolpaths block the drawing row's file; one click makes them again
  // in the drawing, and the row is then prepared again from the drawing as it is now.
  const drawingSource = initialSources[0];
  const drawingData = drawingSource?.kind === 'custom' ? (drawingSource.data as DrawingSourceData) : undefined;
  const [kerfRev, setKerfRev] = useState(0);
  const staleKerfCount = useMemo(
    () => (drawingData ? substituteKerfToolpaths(drawingData.doc, drawingData.scopeIds).stale.length : 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kerfRev],
  );
  const kerfRowCurrent = drawingData?.doc.entities === doc.entities;
  const kerfRefreshPending = useRef<{ from: readonly unknown[]; staleIds: Set<string> } | null>(null);
  const refreshKerf = () => {
    if (!drawingData || drawingData.doc.entities !== docRef.current.entities) return;
    const stale = substituteKerfToolpaths(docRef.current, drawingData.scopeIds).stale;
    if (stale.length === 0) return;
    const made = refreshStaleKerfToolpaths(docRef.current, stale);
    kerfRefreshPending.current = { from: docRef.current.entities, staleIds: new Set(stale.map((k) => k.kerfId)) };
    onApplyDocRef.current(
      (d) => refreshStaleKerfToolpaths(d, substituteKerfToolpaths(d, drawingData.scopeIds).stale).doc,
      staleKerfRefreshedLog(made),
    );
  };
  useEffect(() => {
    const p = kerfRefreshPending.current;
    if (!p || !drawingData || doc.entities === p.from) return;
    kerfRefreshPending.current = null;
    if (drawingData.scopeIds) {
      // A selected old toolpath stands for its outline: the new toolpath of that outline is used.
      const old = new Map(drawingData.doc.entities.map((e) => [e.id, e]));
      drawingData.scopeIds = [
        ...new Set(drawingData.scopeIds.flatMap((id) => (p.staleIds.has(id) && old.has(id) ? kerfSourceEntityIds(old.get(id)!) : [id]))),
      ];
    }
    for (const [id, v] of parsedCache.current) if (v.doc === drawingData.doc) parsedCache.current.delete(id);
    drawingData.doc = doc;
    setKerfRev((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  const optionsRef = useRef(options);
  optionsRef.current = options;
  const planRef = useRef(plan);
  planRef.current = plan;
  const uiLangRef = useRef(uiLang);
  uiLangRef.current = uiLang;

  const process = useCallback(async (item: BatchItem<AiLaserItemResult>, ctx: BatchProcessContext) => {
    const isDa = uiLangRef.current === 'da';
    let parsed: { doc: CadDocument; warnings: string[] } | { error: string } | undefined = parsedCache.current.get(item.id);
    if (!parsed) {
      if (item.source.kind === 'custom') {
        const data = item.source.data as DrawingSourceData;
        parsed = { doc: data.doc, warnings: [] };
      } else {
        const file = item.source.file as File;
        const res = await parseExternalCadFileForNesting(file, 'mm', { askFill });
        parsed = !res.ok
          ? { error: readerUnitsMessage(res.error, uiLangRef.current) }
          : res.doc.entities.length === 0
            ? {
                // The Illustrator tip only helps for .ai / .pdf; an empty or unreadable SVG/DXF gets its own text (UX test R1).
                error: /\.(ai|pdf)$/i.test(file.name)
                  ? tr("No editable vector paths were found in this file. In Adobe Illustrator, re-save with \"Create PDF Compatible File\" enabled (or export SVG / DXF).")
                  : tr("No vector paths were found in this file — it is empty or could not be read. Open it in the program that made it and export it again (SVG or DXF)."),
              }
            : { doc: res.doc, warnings: res.warnings };
      }
      if (!('error' in parsed)) parsedCache.current.set(item.id, parsed);
    }
    if ('error' in parsed) return { error: parsed.error };

    const curPlan = planRef.current;
    const healOn = healRef.current;
    const cur = healOn ? applyLaserHealPlan(optionsRef.current, curPlan) : optionsRef.current;
    const ov = item.overrides;
    const effectiveOpts: AiLaserOptions & { engraveTextLayers: string[] } = {
      ...cur,
      layerRoles: extractLayerOverrides(cur.layerRoles, item.fields, parsed.doc),
      engraveTextLayers: engraveTextLayersFrom(item.fields),
      artworkLayerNames: ARTWORK_FILE_RE.test(item.source.kind === 'custom' ? (item.source.data as DrawingSourceData).doc.name ?? '' : (item.source.file as File).name),
      ignoreHiddenLayers: typeof ov[RULE_SKIP_HIDDEN] === 'boolean' ? ov[RULE_SKIP_HIDDEN] : cur.ignoreHiddenLayers,
      // The file exception governs the whole "double cuts and overlaps" rule, like the plan tick (council R2).
      removeDuplicates: healOn && typeof ov[RULE_MERGE_OVERLAPS] === 'boolean' ? ov[RULE_MERGE_OVERLAPS] : cur.removeDuplicates,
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

    // ailaser-kerfbaner: where an outline has a current CNC / CAM kerf toolpath, that toolpath is cut and the outline
    // is left out (never both, the shared rule of the cut files); an out-of-date toolpath blocks the file until it is
    // made again. A drawing without toolpaths is used as it is (same objects, so the file is as before).
    const sub = substituteKerfToolpaths(parsed.doc, item.source.kind === 'custom' ? (item.source.data as DrawingSourceData).scopeIds : null);
    if (sub.stale.length > 0) return { error: staleKerfFileText(sub.stale.length, uiLangRef.current) };
    const cutDoc = sub.doc;
    const scopeIds = sub.scopeIds;
    // F-031: runs in a worker, so a heavy drawing (many islands to bridge) never freezes the app; Stop ends it.
    const lang = uiLangRef.current;
    // Effective rule state for this file: per-file exceptions can turn double cuts / bridges / arc fitting on or off.
    const on = { ...curPlan.on } as Record<LaserHealRuleId, boolean>;
    on.duplicates = effectiveOpts.removeDuplicates && effectiveOpts.mergeOverlappingCuts !== 'off';
    on.bridges = effectiveOpts.floatingIslands === 'bridge';
    on.smooth = effectiveOpts.curveMode === 'fit-arcs';
    // Laser-Heal analysis for the rules that are off = every rule on at "Your value" (one extra run, only then, also
    // in the worker). Core (no plan): no second run — the plan is not shown and nothing below is used for it.
    const anyOff = healOn && LASER_HEAL_RULE_IDS.some((id) => !on[id]);
    const runs = anyOff ? 2 : 1;
    const progressFor = (run: number) => (p: AiLaserProgress) => {
      const stepText = trFmt("Step {v0} of {v1}", { v0: p.step, v1: p.steps }, lang);
      ctx.reportProgress({ fraction: (run + p.fraction) / runs, text: p.step === 8 ? `${stepText} · ${tr("Stencil bridges")}` : stepText });
    };
    // The check before export runs in its own worker next to the analysis (seconds on a large drawing).
    const checkJob = checkCutPathsAsync(cutDoc, scopeIds, { signal: ctx.signal });
    checkJob.catch(() => undefined); // a stopped analysis also stops the check; its rejection is not an error
    const res = await prepareAiForLaserAsync(cutDoc, effectiveOpts, scopeIds, lang, {
      signal: ctx.signal,
      onProgress: progressFor(0),
    });
    const actual = laserHealFindings(res);
    const allOnFindings = !anyOff
      ? actual
      : laserHealFindings(
          await prepareAiForLaserAsync(
            cutDoc,
            {
              ...applyLaserHealPlan(optionsRef.current, curPlan, true),
              layerRoles: effectiveOpts.layerRoles,
              engraveTextLayers: effectiveOpts.engraveTextLayers,
              artworkLayerNames: effectiveOpts.artworkLayerNames,
              ignoreHiddenLayers: effectiveOpts.ignoreHiddenLayers,
            },
            scopeIds,
            lang,
            { signal: ctx.signal, onProgress: progressFor(1) },
          ),
        );
    const findings = {} as Record<LaserHealRuleId, number>;
    for (const id of LASER_HEAL_RULE_IDS) findings[id] = on[id] ? actual[id] : allOnFindings[id];
    const repairedAll = laserHealRepaired(res);
    const repaired = {} as Record<LaserHealRuleId, number>;
    for (const id of LASER_HEAL_RULE_IDS) repaired[id] = healOn && on[id] ? repairedAll[id] : 0;
    const check = await checkJob;
    // What is used is said in the window: the studio's own kerf is never added to an already offset toolpath.
    if (sub.used > 0) {
      res.notes.push(laserKerfUsedText(sub.used, sub.widths, parsed.doc.settings.units, lang));
      res.noteLinks.push(null);
    }
    return {
      result: { res, findings, on, repaired, check, kerf: sub.used > 0 ? { consumedIds: sub.consumedIds, used: sub.used } : undefined },
      warnings: [...parsed.warnings.map((w) => readerUnitsMessage(w, lang)), ...res.warnings],
    };
  }, []);

  /**
   * laser-heal-ux-01: Laser-Heal with nothing selected does not load the open drawing by itself. It is checked in the
   * background and suggested in the empty list only when it has something to clean (it can still be used anyway).
   * A selection is what the user picked, so it is loaded straight away; Core keeps loading the drawing as before.
   */
  const [loadDrawingAtOpen] = useState(props.loadDrawing === true);
  const suggestDrawing = heal && selectedIds.size === 0 && !loadDrawingAtOpen && Boolean(drawingSource);
  const studioSources = suggestDrawing ? [] : initialSources;
  const [drawingCheck, setDrawingCheck] = useState<{ state: 'checking' | 'done' | 'error'; count: number }>({ state: 'checking', count: 0 });
  useEffect(() => {
    if (!suggestDrawing || !drawingSource) return;
    const ac = new AbortController();
    process(createBatchItem<AiLaserItemResult>(drawingSource), { signal: ac.signal, reportProgress: () => {} })
      .then((out) => {
        if (ac.signal.aborted) return;
        if (!out.result) return setDrawingCheck({ state: 'error', count: 0 });
        const { res, findings, on } = out.result;
        const fixable = LASER_HEAL_RULE_IDS.reduce((n, id) => n + (on[id] ? findings[id] : 0), 0);
        // A join can be part of closing a gap. Do not add base operations to the plan's finding count.
        const planCount = LASER_HEAL_RULE_IDS.reduce((n, id) => n + findings[id], 0);
        setDrawingCheck({ state: 'done', count: fixable ? planCount : otherRepairs(res) });
      })
      .catch(() => {
        if (!ac.signal.aborted) setDrawingCheck({ state: 'error', count: 0 });
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
        header: tr("After"),
        title: tr("Laser-ready preview"),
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
      numCol('cut', 'CUT', tr("Cut contours (CUT)"), (r) => r.stats.cutCount),
      numCol('score', 'SCR', tr("Score / internal detail paths (SCORE)"), (r) => r.stats.scoreCount),
      numCol('engrave', 'ENG', tr("Engrave paths (ENGRAVE)"), (r) => r.stats.engraveCount),
      numCol('open', tr("Open"), tr("Remaining open CUT contours (should be 0)"), (r) => r.stats.openCutsAfter, true),
      numCol('cross', tr("Cross"), tr("Overlapping CUT crossings (should be 0)"), (r) => r.stats.crossingsAfter, true),
      numCol('islands', tr("Isl"), tr("Unbridged floating islands (should be 0)"), (r) => r.stats.floatingIslandsAfter, true),
      {
        id: 'size',
        header: 'mm',
        title: tr("Physical width × height in mm"),
        align: 'right',
        value: (it) => (it.result ? it.result.res.stats.widthMm : null),
        render: (it) =>
          it.result ? (
            <span className="bfs-dim">
              {fmtDec(it.result.res.stats.widthMm, decSep)}×{fmtDec(it.result.res.stats.heightMm, decSep)}
            </span>
          ) : (
            ''
          ),
      },
    ];
  }, [da, decSep]);

  // Include outputFormat unconditionally so per-file `bfs-override-fitArcs` (exact) overrides also revalidate on format switch
  const configKey = JSON.stringify({
    ...options,
    plan: heal ? { k: plan.kerfMm, on: plan.on, v: plan.values } : null,
    uiLang,
    // Only after the toolpaths were made again: the key (and so every result) is otherwise as before.
    ...(kerfRev > 0 ? { kerfRev } : {}),
  });
  const outputKey = options.outputFormat;

  const renderDetails = useCallback(
    (item: BatchItem<AiLaserItemResult>, api: BatchItemApi) => {
      if (!item.result) return null;
      const r = item.result.res;
      const s = r.stats;
      const effectiveOverrides = r.options.layerRoles;
      const groups = getChangeGroups(r);
      const counts = r.preview.changeCounts;
      const beforeMarks = getBeforeMarks(r);
      // Import + processing warnings, exactly what drives the row status ("Check").
      const hasWarnings = (item.warnings?.length ?? r.warnings.length) > 0;
      const totalChanges = AI_LASER_CHANGE_KINDS.reduce((acc, k) => acc + counts[k], 0);
      const warnList = groups.byKind.warning;
      const leftOutCount = aiLaserLeftOutCount(r);
      const holeList = warnList.filter((c) => c.sub === 'small-hole');
      const check = item.result.check;
      const focusHere = focusOn(r);
      const focusLabel = focusHere?.key.startsWith('lo-')
        ? tr("Excluded")
        : focusHere && CHANGE_LABELS[focusHere.change.kind][da ? 'da' : 'en'];
      const noteButton = (key: string, kind: AiLaserChangeKind, text: string, list: readonly AiLaserChange[]) => {
        const active = focusHere?.key === key;
        return (
          <button
            type="button"
            className={`ailaser-note-btn ${active ? 'active' : ''}`}
            data-testid={`ailaser-note-zoom-${key}`}
            data-kind={kind}
            title={tr("Zoom to the spot in the preview (click again for the next one)")}
            onClick={() => goToChange(r, key, list, api)}
          >
            <ChangeGlyph kind={kind} />
            <span className="ailaser-note-text">{text}</span>
            <span className="ailaser-note-pos">
              {active && focusHere ? `${focusHere.idx + 1}/${list.length}${groups.capped.has(key) ? '+' : ''} ›` : tr("Show ›")}
            </span>
          </button>
        );
      };
      return (
        <div className="laser-details ailaser-details" data-testid="ailaser-details">
          <div className="ailaser-scorebar" data-testid="ailaser-scorebar">
            {/* Same rule as the file-list status: ANY warning (import or processing) → no "✓". No count here — warning lines and
                spots count different things (council R6); the summary below lists them. */}
            {/* ailaser-gravyrtekst-01: »100 %« only when nothing is left out of the laser file. */}
            <span className={`ailaser-badge ${r.ready && !hasWarnings ? 'ready' : 'warn'}`} data-testid="ailaser-ready-badge">
              {r.ready && !hasWarnings
                ? leftOutCount > 0
                  ? trFmt("✓ Laser-ready · {count} not included", { count: leftOutCount }, uiLang)
                  : tr("✓ Laser-ready")
                : r.ready
                  ? tr("⚠ Laser-ready — check warnings")
                  : tr("⚠ Check warnings")}
            </span>
            <span>
              <b>{s.cutCount}</b> {tr("CUT ·")} <b>{s.scoreCount}</b> {tr("SCORE ·")} <b>{s.engraveCount}</b> {tr("ENGRAVE")}
            </span>
            <span
              data-testid="ailaser-file-check"
              title={tr("The file as it is, by the same rules as the Pre-Export Check: line ends that meet nothing, gaps up to 0.5 mm (closed for you) and paths lying on top of each other (removed for you).")}
            >
              {tr("In the file now:")} <b className={check.openEnds.length > 0 ? 'bfs-err-text' : ''}>{check.openEnds.length}</b> {tr("loose line ends")} ·{' '}
              <b>{check.smallGaps.length}</b> {tr("small gaps")} · <b>{check.doublePoints.length}</b> {tr("doubled lines")}
            </span>
            <span title={tr("Lines that do not form a closed shape, before → after joining them. After should be 0.")}>
              {tr("Open lines:")} {s.openCutsBefore}→<b className={s.openCutsAfter > 0 ? 'bfs-err-text' : ''}>{s.openCutsAfter}</b>
            </span>
            <span title={tr("Places where two cut outlines cross, before → after. After should be 0.")}>
              {(heal || r.engravingCheck) && 'CUT/CUT · '}{tr("Crossings:")} {s.crossingsBefore}→<b className={s.crossingsAfter > 0 ? 'bfs-err-text' : ''}>{s.crossingsAfter}</b>
            </span>
            {s.engraveCount === 0 && (
              <span data-testid="ailaser-no-engraving">
                {r.text?.leftOut.some((group) => group.kind === 'text')
                  ? tr("Text left out. Choose Engrave to include it.")
                  : tr("No engraving paths. Expected text? Check the original file.")}
              </span>
            )}
            {engravingWarning(r) && (
              <strong className="bfs-err-text" data-testid="ailaser-engraving-warning">
                {r.engravingSpot
                  ? noteButton('engraving', 'warning', `ENGRAVE/CUT · ${engravingWarning(r)}`, [r.engravingSpot])
                  : `ENGRAVE/CUT · ${engravingWarning(r)}`}
              </strong>
            )}
            {(s.selfIntersectionsBefore > 0 || s.selfIntersectionsAfter > 0) && (
              <span title={tr("Outlines that cross themselves, before → after. After should be 0.")}>
                {tr("Crosses itself:")} {s.selfIntersectionsBefore}→
                <b className={s.selfIntersectionsAfter > 0 ? 'bfs-err-text' : ''}>{s.selfIntersectionsAfter}</b>
              </span>
            )}
            <span title={tr("Loose inner parts that would fall out when cut, before → after. Held by bridges = kept in place by small bridges.")}>
              {tr("Loose parts:")} {s.floatingIslandsBefore}→<b className={s.floatingIslandsAfter > 0 ? 'bfs-err-text' : ''}>{s.floatingIslandsAfter}</b>
              {s.islandsBridged > 0 ? ` (${trFmt("{v0} held by bridges", { v0: s.islandsBridged }, uiLang)})` : ''}
            </span>
            <span title={tr("Points in the lines before → after. Fewer points and smooth arcs give a smoother, faster cut.")}>
              {tr("Points:")} {s.verticesBefore}→{s.verticesAfter} · <b>{s.arcsFitted}</b> {tr("smooth arcs")}
            </span>
            <span title={tr("Width × height of the finished part")}>
              <b>
                {fmtDec(s.widthMm, decSep)} × {fmtDec(s.heightMm, decSep)} mm
              </b>
            </span>
          </div>
          <details className="ailaser-numbers-help" data-testid="ailaser-numbers-help">
            <summary>{tr("What do the numbers mean?")}</summary>
            <ul>
              <li>{tr("CUT, SCORE and ENGRAVE: how many lines the laser cuts through, scores (marks without cutting through) and engraves.")}</li>
              <li>{tr("In the file now: what is wrong in the file as it is. Loose line ends meet nothing, small gaps are almost closed, doubled lines lie on top of each other. They are fixed in the result.")}</li>
              <li>{tr("Yellow marks show both closed gaps and joins. For example, two gaps and one join make three marks.")}</li>
              <li>{tr("Before → after: open lines, crossings and loose parts before and after cleaning. After should be 0.")}</li>
              <li>{tr("Points: the number of points in the lines before and after. Fewer points and smooth arcs give a smoother cut.")}</li>
              <li>{tr("Found in the plan: how many places each rule found in this file. Your value is the limit the rule works with.")}</li>
              <li>{tr("At the top: OK files are ready, files to check have a warning, errors could not be read. Reviewed counts the files you have looked at in the preview.")}</li>
            </ul>
          </details>

          {/* ailaser-ukendt-lag-01: Laser Clean's warning and one-click choice for every layer whose name says nothing.
              The choice holds for every file in the list, the saved files and Apply to Drawing. */}
          {r.layers.filter((l) => l.unknown).map((l) => (
            <div key={l.name} className="laser-plan-unknown" data-testid="laser-plan-unknown" data-layer={l.name}>
              <span>
                ⚠{' '}
                {lcText(l.effectiveRole === 'engrave' ? LC_STUDIO.planUnknownEngraved : l.effectiveRole === 'score' ? LC_STUDIO.planUnknownScored : LC_STUDIO.planUnknown, uiLang, { name: l.name })}
              </span>{' '}
              <LayerRoleButtons
                name={l.name}
                layerKey={l.name}
                // Nothing is chosen yet (User Test R2: a lit »Cut« looked like a choice already made).
                role={null}
                choose={chooseUnknownLayer}
              />
            </div>
          ))}

          <div className="laser-legend" aria-label={tr("Legend")}>
            <button
              type="button"
              className={`bfs-seg-btn ailaser-chg-toggle ${showChanges ? 'active' : ''}`}
              aria-pressed={showChanges}
              data-testid="ailaser-show-changes"
              title={
                tr("Unchanged paths keep their colour: red is cut, blue is scored, green is engraved. Thick lines, dash patterns and symbols show what changed in the After view.")
              }
              onClick={() => {
                if (showChanges) setFocus(null);
                setShowChanges(!showChanges);
              }}
            >
              {showChanges ? '◉ ' : '○ '}
              {tr("Show changes")}
            </button>
            <span className="bfs-seg" role="group" aria-label={tr("Preview zoom")}>
              <button
                type="button"
                className={`bfs-seg-btn ${fit === 'full' ? 'active' : ''}`}
                aria-pressed={fit === 'full'}
                data-testid="ailaser-fit-full"
                onClick={() => setFit('full')}
              >
                {tr("Fit full")}
              </button>
              <button
                type="button"
                className={`bfs-seg-btn ${fit === 'cut' ? 'active' : ''}`}
                aria-pressed={fit === 'cut'}
                data-testid="ailaser-fit-cut"
                onClick={() => setFit('cut')}
              >
                {tr("Fit cut")}
              </button>
            </span>
            {showChanges && (
              <span
                className="laser-legend-item bfs-dim"
                data-testid="ailaser-role-legend-note"
                title={tr("With \"Show changes\" on, unchanged geometry is grey in After; the role colours apply to the Before view.")}
              >
                {tr("Before:")}
              </span>
            )}
            <span className="laser-legend-item">
              <span className="laser-swatch" style={{ background: ROLE_COLORS.cut }} /> CUT
            </span>
            <span className="laser-legend-item">
              <span className="laser-swatch" style={{ background: ROLE_COLORS.score }} /> SCORE
            </span>
            <span className="laser-legend-item">
              <span className="laser-swatch" style={{ background: ROLE_COLORS.engrave }} /> {tr("ENGRAVE")}
            </span>
            <span className="laser-legend-item">
              {/* Drawn dashed in the preview, so the swatch is dashed too (user-test R6). */}
              <span className="laser-swatch laser-swatch-dash" style={{ color: ROLE_COLORS.ignore }} /> {tr("Ignored")}
            </span>
            {/* User-test R5: explain every mark the Before view draws (only those present in this file). */}
            {beforeMarks.island && (
              <span className="laser-legend-item" data-testid="ailaser-before-legend-island">
                <span className="laser-swatch laser-swatch-dash" style={{ color: ISLAND_COLOR }} /> {tr("Floating island (before)")}
              </span>
            )}
            {beforeMarks.openEnds && (
              <span className="laser-legend-item" data-testid="ailaser-before-legend-open">
                <span className="laser-swatch-dot" style={{ background: OPEN_END_COLOR }} /> {tr("Open end")}
              </span>
            )}
            {beforeMarks.crossings && (
              <span className="laser-legend-item" data-testid="ailaser-before-legend-crossing">
                <span className="laser-swatch-ring" style={{ borderColor: CROSSING_COLOR }} /> {tr("Crossing")}
              </span>
            )}
            {!showChanges && s.islandsBridged > 0 && (
              <span className="laser-legend-item">
                <span className="laser-swatch" style={{ background: '#2dd4bf' }} /> {tr("Stencil bridges")}
              </span>
            )}
            {!showChanges && s.thinWebsCount > 0 && (
              <span className="laser-legend-item">
                <span className="laser-swatch" style={{ background: '#facc15' }} /> {tr("Thin web")}
              </span>
            )}
          </div>

          {showChanges && (
            <div
              className="laser-legend ailaser-chg-legend"
              role="group"
              aria-label={tr("Changes in the After view (click to show/hide)")}
              data-testid="ailaser-chg-legend"
            >
              <span
                className="laser-legend-item"
                title={tr("Unchanged paths keep their colour: red is cut, blue is scored, green is engraved. Thick lines, dash patterns and symbols show what changed in the After view.")}
              >
                <ChangeGlyph kind="unchanged" /> {tr("Unchanged (keeps its role)")}
              </span>
              {totalChanges === 0 ? (
                <span className="bfs-dim" data-testid="ailaser-chg-none">
                  {r.ready && r.notes.length === 0 && leftOutCount === 0
                    ? tr("No changes — the file was already laser-ready.")
                    : tr("No changes to show in the drawing — see the summary and warnings below.")}
                </span>
              ) : (
                AI_LASER_CHANGE_KINDS.filter((k) => counts[k] > 0).map((k) => {
                  const shown = !hiddenFor(r).has(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      className="ailaser-chg-chip"
                      aria-pressed={shown}
                      data-testid={`ailaser-chg-chip-${k}`}
                      title={
                        shown
                          ? tr("Number of spots (paths / contours) in the After view — the summary may count segments or arcs. Click to show / hide.")
                          : tr("These spots are not marked in the After view (the change itself is still made). Click to mark them.")
                      }
                      onClick={() => toggleKind(k, r)}
                    >
                      <ChangeGlyph kind={k} /> <span className="ailaser-chg-chip-label">{da ? CHANGE_LABELS[k].da : CHANGE_LABELS[k].en}</span>{' '}
                      <b>{counts[k]}</b>
                      {!shown && <span className="ailaser-chg-chip-state"> · {tr("not marked")}</span>}
                    </button>
                  );
                })
              )}
              {totalChanges > 0 && (
                <span className="bfs-dim ailaser-chg-hint">
                  {tr("Click a line in the summary below to zoom to it.")}
                </span>
              )}
            </div>
          )}
          <AiLaserLeftOutPanel
            result={r}
            lang={uiLang}
            activeKey={focusHere?.key ?? null}
            onShow={(key, g) => goToChange(r, key, g.spots.map((sp) => ({ kind: 'warning' as const, sub: 'ignored' as const, at: sp.at, bbox: sp.bbox })), api)}
            onEngrave={(g) => api.setFields(engraveTextFieldPatch(g, LAYER_FIELD_PREFIX))}
          />
          {r.layers.length > 0 && (
            <div className="ailaser-layers" data-testid="ailaser-layers">
              <span className="ailaser-layers-title">{tr("Layer mapping:")}</span>
              {r.layers.map((layer) => {
                const curVal = effectiveOverrides[layer.name] ?? 'auto';
                return (
                  <label key={layer.name} className={`ailaser-layer-chip ${layer.effectiveRole}`} title={`${layer.name} (${layer.entityCount})`}>
                    <span className="ailaser-layer-name">
                      {!layer.visible ? '◌ ' : ''}
                      {layer.name} <span className="bfs-dim">({layer.entityCount})</span>
                    </span>
                    {layer.plotOff && <strong>{tr("Plot off")}</strong>}
                    <select
                      aria-label={`${tr("Role for layer")} ${layer.name}${layer.plotOff ? ` · ${tr("Plot off")}` : ''}`}
                      data-testid={`ailaser-layer-role-${layer.name}`}
                      value={curVal}
                      onChange={(e) => {
                        const v = e.target.value as AiLaserLayerOverride;
                        api.setFields({ [`${LAYER_FIELD_PREFIX}${layer.name}`]: v === 'auto' ? undefined : v });
                      }}
                    >
                      <option value="auto">
                        {tr("Auto")} ({layer.plotOff ? tr("Excluded") : layer.autoRole === 'ignore' ? tr("Ignore") : layer.autoRole.toUpperCase()})
                      </option>
                      <option value="cut">CUT</option>
                      <option value="score">SCORE</option>
                      <option value="engrave">{tr("ENGRAVE")}</option>
                      <option value="ignore">{tr("Ignore")}</option>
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
              {s.smallHolesCount > 0 && (
                <li data-testid="ailaser-small-holes">
                  {noteButton('holes', 'warning', `⚠ ${aiLaserSmallHoleWarning(s.smallHolesCount, s.smallHoleSizesMm, s.holeLimitMm, s.holeLimitFrom, uiLang)}`, holeList)}
                </li>
              )}
              {r.notes.map((n, i) => {
                const link = r.noteLinks[i];
                const list = groups.byNote[i] ?? [];
                const nl = localizeDecimals(n, decSep);
                return <li key={i}>{link && list.length > 0 ? noteButton(`n${i}`, link.kind, `✓ ${nl}`, list) : `✓ ${nl}`}</li>;
              })}
            </ul>
          )}

          <span className="ailaser-sr-only" role="status" aria-live="polite" data-testid="ailaser-chg-status">
            {focusHere
              ? `${tr("Showing")} ${focusHere.idx + 1} / ${focusHere.count}${groups.capped.has(focusHere.key) ? '+' : ''}: ${focusLabel}`
              : ''}
          </span>
        </div>
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [da, decSep, uiLang, fit, showChanges, hiddenKinds, smoothedTouched, focus],
  );

  const fmtMm = (v: number) => fmtDec(v, decSep);
  /** laser-heal-ux-01: a plan rule that also sets a field under Rules & Output says so where it is unticked. */
  const linkedField = (id: LaserHealRuleId): { field: string; value: string } | null => {
    if (id === 'duplicates') return { field: tr("Overlaps"), value: tr("Off (warn only)") };
    if (id === 'smooth') return { field: tr("Curves"), value: tr("Keep curves as drawn") };
    if (id === 'bridges') {
      const v = planOptions.floatingIslands;
      const label = v === 'to-score' ? tr("Move islands to SCORE") : v === 'to-engrave' ? tr("Move islands to ENGRAVE") : tr("Warn only");
      return { field: tr("Islands"), value: label };
    }
    return null;
  };
  const linkedRuleName = (id: LaserHealRuleId): string =>
    id === 'duplicates' ? tr("Remove lines drawn twice or on top of others") : id === 'smooth' ? tr("Smooth curves that have too many points") : tr("Hold loose inner parts with small bridges");
  /** Next to a linked field in Rules & Output: why it shows what it shows. */
  const setByPlanNote = (id: LaserHealRuleId) =>
    heal && !plan.on[id] ? (
      <span className="ailaser-linked-note" data-testid={`ailaser-linked-note-${id}`}>
        {trFmt("Set by the plan: \"{rule}\" is unticked", { rule: linkedRuleName(id) }, uiLang)}
      </span>
    ) : null;
  /** Plan rows in the order of the F-002 brief. `label` ends where "Your value" continues the sentence. */
  const healText = (id: LaserHealRuleId): { label: string; title: string } => {
    switch (id) {
      case 'dust':
        return {
          label: tr("Remove tiny loose bits smaller than"),
          title: tr("Deletes isolated CUT / SCORE paths (or connected groups of them) whose whole size is below the value. A short piece of a longer outline is never deleted."),
        };
      case 'gaps':
        return {
          label: tr("Close small gaps up to"),
          title: trFmt("Closes gaps up to your value when that closes a shape, for example a part outline drawn in pieces. Loose ends that do not close a shape are joined only up to {v0} mm apart. Off: only ends that touch are joined.", { v0: fmtMm(Math.min(options.joinToleranceMm, plan.values.gaps)) }, uiLang),
        };
      case 'microHoles':
        return {
          label: tr("Remove holes too small to cut, smaller than"),
          title: tr("Deletes holes and loose specks that are smaller than the value: the beam would burn them out instead of cutting them."),
        };
      case 'duplicates':
        return {
          label: tr("Remove lines drawn twice or on top of others"),
          title: tr("Deletes paths that lie on top of each other and joins overlapping CUT contours, so the laser never cuts the same line twice."),
        };
      case 'corners':
        return {
          label: tr("Round off very sharp tips (under 20°) and tiny notches up to"),
          title: tr("Straight-edged CUT contours only: a tiny notch on a straight edge is straightened, and a tip sharper than 20° gets a flat as wide as the kerf so it does not burn away."),
        };
      case 'smooth':
        return {
          label: tr("Smooth curves that have too many points, max. change"),
          title: tr("Refits dense curves as smooth circular arcs that stay within the value of the original shape."),
        };
      case 'slits':
        return {
          label: tr("Turn thin slits into one marked line (SCORE), narrower than"),
          title: tr("A straight closed slit narrower than the value is replaced by one centre line on SCORE: the beam width makes the slit."),
        };
      case 'bridges':
      default:
        return {
          label: tr("Hold loose inner parts with small bridges, width"),
          title: tr("Holds a loose inner island (a part inside a hole) in place with bridges of this width, so it does not fall out."),
        };
    }
  };
  /** Repairs outside the 8 Laser-Heal rules (the studio's base clean-up), as counted in the summary on the right. */
  const otherRepairs = (res: AiLaserResult): number => {
    const st = res.stats;
    return (
      st.joinedSegments +
      st.openRoutedToScore +
      st.openRoutedToEngrave +
      st.openExpandedToSlots +
      st.selfIntersectionsRepaired +
      st.islandsMovedToMark
    );
  };
  const renderHealPanel = useCallback(
    (item: BatchItem<AiLaserItemResult> | null, api: BatchItemApi | null) => {
      const rec = laserHealRecommended(plan.kerfMm);
      const res = item?.result?.res ?? null;
      const findings = item?.result?.findings ?? null;
      const busy = item !== null && (item.status === 'queued' || item.status === 'processing');
      const groups = res ? getChangeGroups(res) : null;
      const focusHere = res ? focusOn(res) : null;
      // Effective per file (a per-file exception can turn a rule off); before the first result: the plan's ticks.
      const ruleOn = (id: LaserHealRuleId): boolean => item?.result?.on[id] ?? plan.on[id];
      const total = findings ? LASER_HEAL_RULE_IDS.reduce((acc, id) => acc + findings[id], 0) : 0;
      const repaired = item?.result?.repaired ?? null;
      const willFix = repaired ? LASER_HEAL_RULE_IDS.reduce((acc, id) => acc + repaired[id], 0) : 0;
      const drawingChanged = item ? sourceIsStale(item) : false;
      const rulesWithFindings = findings ? LASER_HEAL_RULE_IDS.filter((id) => findings[id] > 0).length : 0;
      const anyEdited = Object.keys(plan.edited).length > 0;
      let status: React.ReactNode;
      let statusKind: 'busy' | 'ok' | 'info' | 'err' = 'info';
      if (!item) status = tr("Select a file in the list to see its plan.");
      else if (busy) {
        statusKind = 'busy';
        status = tr("Analysing…");
      } else if (item.status === 'error' && item.error === tr("Stopped by you — nothing was changed.")) {
        // Abort is the user's choice, not a failure of the file (user test R1 S6, bank-f-002-04).
        status = trFmt("Stopped by you before the analysis finished — nothing was changed. Click “{v0}” to analyse the file again.", { v0: tr("Retry failed files") }, uiLang);
      } else if (item.status === 'error' || !findings) {
        statusKind = 'err';
        status = tr("This file could not be analysed — see the error in the list.");
      } else if (drawingChanged) {
        statusKind = 'err';
        status = tr("The drawing has changed since the studio read it (another file was applied, or it was edited). Close the studio and open Laser Studio again to prepare the drawing as it is now.");
      } else if (res && removesOnlyDust(res)) {
        status = item.source.kind === 'custom'
          ? trFmt("Dust strokes to remove: {v0}. Nothing will remain to cut or save.", { v0: res.stats.dustRemoved }, uiLang)
          : trFmt("Dust strokes filtered out: {v0}. There is nothing to insert or save. The original file is unchanged.", { v0: res.stats.dustRemoved }, uiLang);
      } else if (res && res.allEntities.length === 0) {
        statusKind = 'err';
        status = tr("Nothing to cut here: this file or selection has no lines, curves or shapes (text is not cut). Select geometry in the drawing, or add another file.");
      } else if (engravingWarning(res)) {
        statusKind = 'err';
        status = engravingWarning(res)!;
      } else if (total === 0 && res && otherRepairs(res) > 0) {
        // Laser-Heal found nothing, but the studio's base repairs (open paths → SCORE, joins…) still change the
        // file — never call it "already clean" next to "Open: 2→0" (UX test R2).
        status = trFmt("No Laser-Heal problems for this kerf. {v0} other repairs (e.g. open paths to SCORE) are listed on the right — “Apply plan to drawing” applies them too.", { v0: otherRepairs(res) }, uiLang);
      } else if (total === 0) {
        statusKind = 'ok';
        status = tr("No problems found for this kerf — the file is already clean. “Apply plan to drawing” still sorts the paths onto CUT / SCORE / ENGRAVE.");
      } else if (willFix === 0 && LASER_HEAL_RULE_IDS.some((id) => findings[id] > 0 && ruleOn(id))) {
        // A ticked rule found something it could not repair (e.g. an island no bridge can reach): never claim the
        // rules are ticked off (council R2).
        statusKind = 'err';
        status = trFmt("Findings: {v0} — they could not be repaired automatically (e.g. an island no bridge can reach). See the warnings on the right.", { v0: total }, uiLang);
      } else if (willFix === 0 && res && otherRepairs(res) > 0) {
        status = trFmt("Findings: {v0} — every rule with findings is turned off (in the plan or under Exceptions for this file). {v1} other repairs (e.g. open paths or islands to SCORE) are listed on the right and are still applied.", { v0: total, v1: otherRepairs(res) }, uiLang);
      } else if (willFix === 0) {
        status = trFmt("Findings: {v0} — but every rule with findings is turned off (in the plan or under Exceptions for this file), so nothing will be repaired.", { v0: total }, uiLang);
      } else {
        status = trFmt("Findings: {v0} in {v1} of 8 rules · to repair: {v2}. The After view shows the result; your drawing changes only when you press “Apply plan to drawing”.", { v0: total, v1: rulesWithFindings, v2: willFix }, uiLang);
      }
      // A gap value below the recommendation can leave a nearly closed shape open, and open paths go to SCORE: say so
      // next to the plan instead of only in the summary (UX test R2).
      const gapHint =
        res && plan.on.gaps && plan.values.gaps < rec.gaps && res.stats.openRoutedToScore > 0
          ? trFmt("{v0} open paths stay open and go to SCORE (not cut). Your gap value is below the recommended {v1} mm — raise it if they should be cut.", { v0: res.stats.openRoutedToScore, v1: fmtMm(rec.gaps) }, uiLang)
          : null;
      // While the file is (re-)analysed Apply stays clickable: the studio applies the fresh result once it is in.
      const applyDisabled = !api?.apply || (!api.canApply && !busy);
      const rangeText = (min: number, max: number) =>
        trFmt("Use a value from {v0} to {v1} mm — the previous value was kept.", { v0: fmtMm(min), v1: fmtMm(max) }, uiLang);
      return (
        <section className="ailaser-heal" aria-labelledby="ailaser-heal-title" data-testid="ailaser-heal">
          <div className="ailaser-heal-head">
            <h3 id="ailaser-heal-title" className="ailaser-heal-title">
              {tr("Laser-Heal — action plan")}
            </h3>
            <label className="ailaser-heal-kerf" title={tr("Width of the laser cut (kerf). Typical 0.1–0.3 mm. The recommended values follow it.")}>
              {tr("Kerf (cut width)")}{' '}
              <input
                type="text"
                inputMode="decimal"
                className="laser-short ailaser-num"
                data-testid="ailaser-heal-kerf"
                aria-label={tr("Kerf (laser cut width) in mm")}
                defaultValue={fmtMm(plan.kerfMm)}
                key={`kerf-${plan.kerfMm}-${decSep}`}
                onKeyDown={blurOnEnter}
                onBlur={(e) => {
                  const v = parseDec(e.target.value);
                  if (Number.isFinite(v) && v >= LASER_HEAL_KERF_MIN_MM && v <= LASER_HEAL_KERF_MAX_MM) {
                    setRangeNote(null);
                    if (v !== plan.kerfMm) setPlan((p) => setLaserHealKerf(p, v));
                  } else {
                    e.target.value = fmtMm(plan.kerfMm);
                    setRangeNote(rangeText(LASER_HEAL_KERF_MIN_MM, LASER_HEAL_KERF_MAX_MM));
                  }
                }}
              />{' '}
              mm
            </label>
            <button
              type="button"
              className="mini-btn"
              data-testid="ailaser-heal-reset"
              disabled={!anyEdited}
              title={tr("Set every value back to the recommendation for this kerf")}
              onClick={() => setPlan((p) => resetLaserHealValues(p))}
            >
              {tr("Use recommended")}
            </button>
            {!healIsDefault && (
              <>
                {remembered && (
                  <span className="ailaser-heal-remembered bfs-dim" data-testid="ailaser-heal-remembered">
                    {tr("Your settings from last time")}
                  </span>
                )}
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="ailaser-heal-defaults"
                  title={tr("Your choices are remembered on this computer. This sets every rule, value and setting back to the defaults (one Undo step).")}
                  onClick={resetToDefaultSettings}
                >
                  {tr("Default settings")}
                </button>
              </>
            )}
          </div>
          <table className="ailaser-heal-table" data-testid="ailaser-heal-table">
            <thead>
              <tr>
                <th scope="col" className="ailaser-heal-on">
                  <span className="ailaser-sr-only">{tr("On")}</span>
                </th>
                <th scope="col">{tr("Rule")}</th>
                <th scope="col" className="num">{tr("Found")}</th>
                <th scope="col" className="num">{tr("Recommended")}</th>
                <th scope="col" className="num">{tr("Your value")}</th>
              </tr>
            </thead>
            <tbody>
              {LASER_HEAL_RULE_IDS.map((id) => {
                const text = healText(id);
                const range = LASER_HEAL_RANGES[id];
                const n = findings ? findings[id] : null;
                const spots = groups?.byHeal[id] ?? [];
                const key = `h:${id}`;
                const active = focusHere?.key === key;
                const labelId = `ailaser-heal-${id}-label`;
                return (
                  <tr key={id} data-testid={`ailaser-heal-row-${id}`} data-on={plan.on[id] ? '1' : '0'} className={plan.on[id] ? '' : 'off'}>
                    <td className="ailaser-heal-on">
                      <input
                        type="checkbox"
                        checked={plan.on[id]}
                        aria-labelledby={labelId}
                        data-testid={`ailaser-heal-on-${id}`}
                        onChange={(e) => setPlan((p) => setLaserHealRuleOn(p, id, e.target.checked))}
                      />
                    </td>
                    <td className="ailaser-heal-rule" id={labelId} title={text.title}>
                      <span className="ailaser-heal-rule-text">{text.label}</span>
                      {!plan.on[id] && linkedField(id) && (
                        <span className="ailaser-heal-linked" data-testid={`ailaser-heal-linked-${id}`}>
                          {trFmt("Also sets {field} in Rules & Output to: {value}", linkedField(id)!, uiLang)}
                        </span>
                      )}
                    </td>
                    <td className="num" data-testid={`ailaser-heal-found-${id}`} data-count={n ?? ''}>
                      {n === null ? (
                        <span className="bfs-dim">…</span>
                      ) : n > 0 && ruleOn(id) && res && api && spots.length > 0 ? (
                        <button
                          type="button"
                          className={`ailaser-heal-zoom ${active ? 'active' : ''}`}
                          data-testid={`ailaser-heal-zoom-${id}`}
                          title={tr("Zoom to the spot in the preview (click again for the next one)")}
                          onClick={() => goToChange(res, key, spots, api)}
                        >
                          {active && focusHere ? `${focusHere.idx + 1}/${spots.length}${groups?.capped.has(key) ? '+' : ''}` : n} ›
                        </button>
                      ) : n > 0 && !ruleOn(id) ? (
                        <span
                          className="ailaser-heal-skipped"
                          title={
                            plan.on[id]
                              ? tr("Found, but this rule is turned off for this file (Exceptions for this file) — it will not be repaired.")
                              : tr("Found, but this rule is ticked off — it will not be repaired.")
                          }
                        >
                          {n} <span className="bfs-dim">{tr("skipped")}</span>
                        </span>
                      ) : (
                        <span className={n === 0 ? 'bfs-dim' : ''}>{n}</span>
                      )}
                    </td>
                    <td className="num bfs-dim">{range ? `${fmtMm(rec[id])} mm` : '—'}</td>
                    <td className="num">
                      {range ? (
                        <span className="ailaser-heal-value">
                          <input
                            type="text"
                            inputMode="decimal"
                            className={`laser-short ailaser-num ${plan.edited[id] ? 'edited' : ''}`}
                            data-testid={`ailaser-heal-value-${id}`}
                            aria-label={`${tr("Your value")}: ${text.label} (mm)`}
                            defaultValue={fmtMm(plan.values[id])}
                            key={`v-${id}-${plan.values[id]}-${decSep}`}
                            onKeyDown={blurOnEnter}
                            onBlur={(e) => {
                              const v = parseDec(e.target.value);
                              if (Number.isFinite(v) && v >= range.min && v <= range.max) {
                                setRangeNote(null);
                                if (v !== plan.values[id]) setPlan((p) => setLaserHealValue(p, id, v));
                              } else {
                                e.target.value = fmtMm(plan.values[id]);
                                setRangeNote(rangeText(range.min, range.max));
                              }
                            }}
                          />{' '}
                          mm
                        </span>
                      ) : (
                        <span className="bfs-dim">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="ailaser-heal-foot">
            {rangeNote && (
              <div className="ailaser-heal-range" role="alert" data-testid="ailaser-heal-range">
                {rangeNote}
              </div>
            )}
            {gapHint && (
              <div className="ailaser-heal-range" data-testid="ailaser-heal-gap-hint">
                {gapHint}
              </div>
            )}
            <span className={`ailaser-heal-status ${statusKind}`} role="status" aria-live="polite" data-testid="ailaser-heal-status">
              {status}
            </span>
            <button
              type="button"
              className="mini-btn accent ailaser-heal-apply"
              data-testid="ailaser-heal-apply"
              disabled={applyDisabled}
              title={
                applyDisabled
                  ? unknownLayerNames(res).length > 0
                    ? lcText(LC_STUDIO.unknownBlocker, uiLang, { names: unknownLayerNames(res).join(', ') })
                    : tr("Nothing to apply for this file right now.")
                  : tr("Apply the plan to the drawing (one Undo step) and show the result")
              }
              onClick={() => api?.apply?.()}
            >
              {tr("Apply plan to drawing")}
            </button>
            {item && (
              <span className={`ailaser-heal-apply-what ${api?.applied ? 'done' : 'bfs-dim'}`} data-testid="ailaser-heal-apply-what">
                {api?.applied
                  ? tr("Already in your drawing. Ctrl+Z takes it out again.")
                  : item.source.kind === 'custom'
                    ? tr("Puts the cleaned lines in your drawing in place of the old ones. Ctrl+Z undoes it.")
                    : tr("Adds the cleaned file to your drawing, beside what is there. Ctrl+Z undoes it.")}
              </span>
            )}
            {item && api && api.itemCount > 1 && (
              <span className="ailaser-heal-target bfs-dim" data-testid="ailaser-heal-target">
                {trFmt("Applies to: {v0}", { v0: item.fileName }, uiLang)}
              </span>
            )}
          </div>
        </section>
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plan, da, focus, uiLang, decSep, rangeNote, options.joinToleranceMm],
  );

  const operation = useMemo<BatchOperation<AiLaserItemResult>>(
    () => ({
      id: 'ai-to-laser',
      reportBase: heal ? 'Laser-Heal' : undefined,
      warningInDetails: (item, warning) => warning === engravingWarning(item.result?.res),
      compactSettings: heal && staleKerfCount === 0,
      archiveName: heal ? (names) => names.length === 1
        ? names[0].replace(/\.[^.]+$/, '') + '.zip'
        : `Laser-Heal-${names.length}.zip` : undefined,
      title: tr("Laser Studio"),
      subtitle: tr("Prepare DXF, DWG, .ai, SVG or PDF files as laser-ready CUT / SCORE / ENGRAVE files without losing detail."),
      saveHint: heal ? tr("Save writes the ticked files as new laser files. Your drawing is not changed.") : undefined,
      emptyContent: heal ? ({ addSources }) => (
        <div className="ailaser-start" data-testid="ailaser-start">
          <div className="bfs-empty-title">{tr("Get a file ready for the laser cutter")}</div>
          <ol className="ailaser-start-steps">
            <li>{tr("Add your file with + Add Files… below, or drop it here. Files from drawing programs work: .ai, .svg, .pdf, .dxf and .dwg.")}</li>
            <li>{tr("Look at the plan and the After picture. Your drawing does not change yet.")}</li>
            <li>{tr("\"Apply plan to drawing\" puts the result in your drawing. \"Save\" writes a new file for the laser cutter.")}</li>
          </ol>
          {suggestDrawing && drawingSource && (
            <div className="ailaser-suggest" data-testid="ailaser-suggest" data-state={drawingCheck.state} data-count={drawingCheck.count}>
              {drawingCheck.state === 'checking' ? (
                <span className="bfs-dim">{tr("Checking your open drawing…")}</span>
              ) : drawingCheck.state === 'done' && drawingCheck.count > 0 ? (
                <>
                  <span>
                    {drawingCheck.count === 1
                      ? tr("Your open drawing has 1 thing to clean.")
                      : trFmt("Your open drawing has {count} things to clean.", { count: drawingCheck.count }, uiLang)}
                  </span>
                  <button type="button" className="mini-btn accent" data-testid="ailaser-suggest-load" onClick={() => addSources([drawingSource])}>
                    {tr("Clean the open drawing")}
                  </button>
                </>
              ) : (
                <>
                  <span className="bfs-dim">
                    {drawingCheck.state === 'done' ? tr("Your open drawing has nothing to clean.") : tr("Your open drawing could not be checked.")}
                  </span>
                  <button type="button" className="mini-btn" data-testid="ailaser-suggest-load" onClick={() => addSources([drawingSource])}>
                    {tr("Use the open drawing anyway")}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      ) : undefined,
      renderListTools: suggestDrawing && drawingSource
        ? (items, _selected, { addSources }) =>
            items.length > 0 && !items.some((it) => it.source.kind === 'custom') ? (
              <div className="ailaser-list-tools">
                <button type="button" className="mini-btn" data-testid="ailaser-add-drawing" onClick={() => addSources([drawingSource])}>
                  {tr("+ Open drawing")}
                </button>
              </div>
            ) : null
        : undefined,
      emptyHint: heal ? undefined : (
        <>
          {tr("Drop one or more Adobe Illustrator")} <b>.ai</b> {tr("files (or")} <b>.svg / .pdf / .dxf</b>{tr(") here — or click")} <b>{tr("+ Add Files…")}</b> {tr("for automatic cleanup, island bridging, micro-gap closing, smooth arc fitting, and 1-click DXF/SVG export.")}
        </>
      ),
      // A file with an unknown layer name is not saved until the user has chosen (User Test R1: "cut for now" was easy
      // to miss and the file was written anyway). The choice buttons sit next to the warning, so this is no dead end.
      saveBlocker: (item) => {
        const names = unknownLayerNames(item.result?.res);
        return names.length > 0 ? lcText(LC_STUDIO.unknownBlocker, uiLang, { names: names.join(', ') }) : null;
      },
      accept: '.ai,.svg,.pdf,.dxf,.dwg',
      acceptLabel: '.AI · .SVG · .PDF · .DXF · .DWG',
      outputExt: options.outputFormat === 'svg' ? '.svg' : '.dxf',
      defaultSuffix: '_laser',
      downloadOnly: true,
      directSingleFileDownload: true,
      stoppable: true,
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
          label: tr("Ignore hidden Illustrator layers"),
          description: tr("Skips layers that are hidden or frozen in the .ai file (sketches, references)."),
          defaultOn: options.ignoreHiddenLayers,
        },
        {
          id: RULE_MERGE_OVERLAPS,
          ...(heal
            ? {
                label: tr("Remove lines drawn twice or on top of others"),
                description: tr("Removes lines drawn twice and joins crossing closed CUT shapes into one, so the laser never cuts the same line twice or cuts through the part."),
                defaultOn: planOptions.removeDuplicates && planOptions.mergeOverlappingCuts !== 'off',
              }
            : {
                label: tr("Merge overlapping cuts (Boolean Union)"),
                description: tr("Fuses crossing closed CUT contours so the laser never slices through the part."),
                defaultOn: options.mergeOverlappingCuts !== 'off',
              }),
        },
        {
          id: RULE_BRIDGE_ISLANDS,
          label: tr("Auto stencil bridges on floating islands"),
          description: tr("Connects floating inner islands (depth >= 2) to the surrounding body with clean tabs so nothing drops out."),
          defaultOn: planOptions.floatingIslands !== 'warn',
        },
        {
          id: RULE_FIT_ARCS,
          label: tr("Fit smooth laser arcs (R12-ready)"),
          description: heal
            ? tr("Converts heavy splines to smooth tangent circular arcs within the plan's curve tolerance for smooth laser motion.")
            : tr("Converts heavy splines to smooth tangent circular arcs within tolerance (0.03 mm) for smooth laser motion."),
          defaultOn: planOptions.curveMode === 'fit-arcs',
        },
      ],
      process,
      columns,
      itemVerb: 'prepared',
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
      renderSidePanel: heal ? renderHealPanel : undefined,
      buildOutput: (item) => {
        if (!item.result || item.result.res.allEntities.length === 0) return null;
        const baseName = batchItemOutputName(item).replace(/\.[^.]+$/, '') || 'laser_ready';
        const out = writeAiLaserOutput(item.result.res, baseName, options.outputFormat);
        return { fileName: `${baseName}${out.ext}`, bytes: out.bytes, mimeType: out.mimeType };
      },
      reportFields: (item): Record<string, string | number> => {
        if (!item.result) return {};
        const { res } = item.result;
        const s = res.stats;
        const layers = Object.entries(res.options.layerRoles).map(([name, role]) => `${name}=${role}`);
        const text = engraveTextLayersFrom(item.fields).map(name => `${name}=engrave-text`);
        return {
          overrides: [baseBatchReportRow(item).overrides, ...layers, ...text].filter(Boolean).join(' '),
          engravedTexts: res.text?.engravedTexts ?? 0,
          engravingCheck: res.engravingCheck ?? '',
          ready: res.ready ? 'yes' : 'no',
          leftOut: aiLaserLeftOutCount(item.result.res),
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
      reportItemMeta: (item) => item.result ? { effectiveOptions: item.result.res.options } : {},
      reportMeta: (items) => ({
        // A single report describes the actual file. A batch has shared defaults and per-file exceptions.
        options: (items.length === 1 && items[0].result?.res.options) || (heal ? planOptions : options),
        ...(heal ? { laserHeal: { kerfMm: plan.kerfMm, on: plan.on, values: plan.values } } : {}),
      }),
      applyToDrawing: {
        label: heal ? tr("Apply plan to drawing") : tr("Apply to Drawing"),
        allowUploadedFiles: true,
        // laser-heal-ux-01: after Apply the studio steps aside even for one file, with a way back.
        stayAfterApply: heal,
        appliedHint: heal ? tr("Applied to your drawing: red = CUT, blue = SCORE, green = ENGRAVE. Ctrl+Z undoes it.") : undefined,
        // With Laser-Heal (Preview) the plan's button is the one commit action (UX test R1: two buttons did the same).
        footerButton: !heal,
        canApply: (item) =>
          Boolean(item.result && (item.result.res.allEntities.length > 0 ||
            (heal && item.source.kind === 'custom' && removesOnlyDust(item.result.res)))) &&
          unknownLayerNames(item.result?.res).length === 0 &&
          (item.source.kind !== 'custom' || (item.source.data as DrawingSourceData).doc.entities === docRef.current.entities),
        apply: (item, ctx) => {
          if (!item.result) return;
          const r = item.result.res;
          const s = r.stats;
          const drawScope = item.source.kind === 'custom' ? (item.source.data as DrawingSourceData).scopeIds : null;
          // The outline and its toolpath both went into the laser file, so Apply replaces both (ailaser-kerfbaner).
          const scopeIds = drawScope && item.result.kerf ? [...drawScope, ...item.result.kerf.consumedIds] : drawScope;
          const append = item.source.kind !== 'custom';
          const healed = item.result.repaired;
          const healedCount = LASER_HEAL_RULE_IDS.reduce((acc, id) => acc + healed[id], 0);
          const healNote = healedCount > 0 ? (da ? ` Laser-Heal: ${healedCount} rettet.` : ` Laser-Heal: ${healedCount} repaired.`) : '';
          // ailaser-gravyrtekst-01: Apply removes only what went into the laser file and says what stayed.
          const kept = append ? '' : aiLaserKeptSummary(r, uiLang);
          const summary = [engravingWarning(r), aiLaserApplySummary(s, da), kept].filter(Boolean).join(' ') + healNote;
          if (item.source.kind === 'custom') {
            appliedDrawingRows.current.set(item.id, { snap: (item.source.data as DrawingSourceData).doc.entities, after: null, undone: false });
          }
          onApplyDocRef.current(
            (d) => applyAiLaserKeepingLeftOut(d, r, { scopeIds: scopeIds ? new Set(scopeIds) : null, append, placeBeside: append }),
            summary,
            // The studio closes after this Apply (Core, one file): the App confirms it on the canvas. Laser-Heal steps
            // aside instead and says it in its own bar.
            { notice: !heal && ctx.itemCount <= 1 && item.note.trim() === '' },
          );
        },
      },
      settingsPanel: (
        <div className="laser-settings ailaser-settings" data-testid="ailaser-settings">
          {staleKerfCount > 0 && drawingData && (
            <div className="ailaser-heal-range ailaser-kerf-stale" role="alert" data-testid="ailaser-kerf-stale">
              {staleKerfFileText(staleKerfCount, uiLang)}{' '}
              <button
                type="button"
                data-testid="ailaser-kerf-refresh"
                disabled={!kerfRowCurrent}
                onClick={refreshKerf}
              >
                {staleKerfRefreshLabel(uiLang)}
              </button>
            </div>
          )}
          <div className="laser-settings-row ailaser-settings-row">
            <label>
              {tr("Preset")}{' '}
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
              {tr("Output format")}{' '}
              <select
                data-testid="ailaser-format"
                value={options.outputFormat}
                onChange={(e) => patchOptions({ outputFormat: e.target.value as AiLaserOutputFormat })}
              >
                <option value="dxf-r12">{tr("DXF R12 (Universal laser)")}</option>
                <option value="dxf-r2000">{tr("DXF R2000 (Exact splines)")}</option>
                <option value="svg">{tr("SVG 1:1 mm (LightBurn / Glowforge)")}</option>
              </select>
            </label>
            <label title={tr("Optional target physical width in mm (blank = keep exact 1:1 original scale)")}>
              {tr("Target width")}{' '}
              <CommitNumberInput
                className="laser-short ailaser-num"
                min={1}
                max={10000}
                step={1}
                placeholder="1:1"
                data-testid="ailaser-target-width"
                value={options.targetWidthMm ?? null}
                key={`tw-${options.preset}`}
                onCommit={(v) => {
                  if (v === null) {
                    if (options.targetWidthMm !== null) patchOptions({ targetWidthMm: null });
                  } else if (v >= 1 && v <= 10000) patchOptions({ targetWidthMm: v });
                }}
              />{' '}
              mm
            </label>
            {/* Core: the gap, curve tolerance and bridge values are set here; with Laser-Heal (Preview) in the plan. */}
            {!heal && (
              <label title={tr("Auto-close near-closed contours with start/end gap <= value (mm)")}>
                {tr("Close gaps ≤")}{' '}
                <CommitNumberInput
                  className="laser-short ailaser-num"
                  min={0}
                  max={5}
                  step={0.05}
                  data-testid="ailaser-close-gap"
                  value={options.closeMicroGapMm}
                  key={`gap-${options.preset}`}
                  onCommit={(v) => {
                    if (v !== null && v >= 0 && v <= 5) patchOptions({ closeMicroGapMm: v });
                  }}
                />{' '}
                mm
              </label>
            )}
            <label title={tr("Holes smaller than the sheet thickness are flagged with their size (never removed). Empty: the thickness set in the drawing (Properties › Cut list), else a 1 mm standard limit.")}>
              {tr("Sheet thickness")}{' '}
              <CommitNumberInput
                className="laser-short ailaser-num"
                min={0.1}
                max={100}
                step={0.5}
                placeholder={drawingThicknessMm ? String(drawingThicknessMm) : tr("none")}
                data-testid="ailaser-sheet-thickness"
                value={options.sheetThicknessMm ?? null}
                onCommit={(v) => {
                  if (v === null) patchOptions({ sheetThicknessMm: undefined });
                  else if (v >= 0.1 && v <= 100) patchOptions({ sheetThicknessMm: v });
                }}
              />{' '}
              mm
            </label>
            <label>
              {tr("Curves")}{' '}
              <select
                data-testid="ailaser-curve-mode"
                value={heal ? (plan.on.smooth ? 'fit-arcs' : 'exact') : options.curveMode}
                title={heal ? tr("Same as the Laser-Heal rule \"Smooth curves that have too many points\"") : undefined}
                onChange={(e) =>
                  heal
                    ? setPlan((p) => setLaserHealRuleOn(p, 'smooth', (e.target.value as AiLaserCurveMode) === 'fit-arcs'))
                    : patchOptions({ curveMode: e.target.value as AiLaserCurveMode })
                }
              >
                <option value="fit-arcs">{tr("Smooth into arcs")}</option>
                <option value="exact">{tr("Keep curves as drawn")}</option>
              </select>
              {setByPlanNote('smooth')}
            </label>
            {!heal && (
              <label title={tr("Max chordal error in mm (default 0.03 mm = zero visible detail loss)")}>
                {tr("Tol")}{' '}
                <CommitNumberInput
                  className="laser-short ailaser-num"
                  min={0.005}
                  max={0.25}
                  step={0.005}
                  data-testid="ailaser-curve-tol"
                  value={options.curveToleranceMm}
                  key={`ct-${options.preset}`}
                  onCommit={(v) => {
                    if (v !== null && v >= 0.005 && v <= 0.25) patchOptions({ curveToleranceMm: v });
                  }}
                />{' '}
                mm
              </label>
            )}
          </div>

          <div className="laser-settings-row ailaser-settings-row">
            <label>
              {tr("Internal open")}{' '}
              <select
                data-testid="ailaser-open-inside"
                value={options.openInsideAction}
                onChange={(e) => patchOptions({ openInsideAction: e.target.value as AiLaserOpenAction })}
              >
                <option value="score">{tr("Mark as SCORE line")}</option>
                <option value="engrave">{tr("Route to ENGRAVE")}</option>
                <option value="expand-slot">{tr("Expand to cut slot (CUT)")}</option>
                <option value="keep-cut">{tr("Keep on CUT")}</option>
                <option value="ignore">{tr("Ignore")}</option>
              </select>
            </label>
            <label>
              {tr("Overlaps")}{' '}
              <select
                data-testid="ailaser-merge-overlaps"
                value={planOptions.mergeOverlappingCuts}
                title={heal ? tr("Same as the Laser-Heal rule \"Remove lines drawn twice or on top of others\"") : undefined}
                onChange={(e) => {
                  const v = e.target.value as AiLaserMergeMode;
                  if (!heal) {
                    patchOptions({ mergeOverlappingCuts: v });
                    return;
                  }
                  if (v !== 'off') patchOptions({ mergeOverlappingCuts: v });
                  setPlan((p) => setLaserHealRuleOn(p, 'duplicates', v !== 'off'));
                }}
              >
                <option value="all-cut">{tr("Join overlapping cut shapes")}</option>
                <option value="same-layer">{tr("Same layer only")}</option>
                <option value="off">{tr("Off (warn only)")}</option>
              </select>
              {setByPlanNote('duplicates')}
            </label>
            <label>
              {tr("Islands")}{' '}
              <select
                data-testid="ailaser-islands"
                value={planOptions.floatingIslands}
                title={heal ? tr("\"Auto stencil bridges\" is the Laser-Heal rule \"Hold loose inner parts with small bridges\"") : undefined}
                onChange={(e) => {
                  const v = e.target.value as AiLaserIslandMode;
                  if (!heal) {
                    patchOptions({ floatingIslands: v });
                    return;
                  }
                  if (v !== 'bridge') patchOptions({ floatingIslands: v });
                  setPlan((p) => setLaserHealRuleOn(p, 'bridges', v === 'bridge'));
                }}
              >
                <option value="bridge">{tr("Auto stencil bridges (tabs)")}</option>
                <option value="to-score">{tr("Move islands to SCORE")}</option>
                <option value="to-engrave">{tr("Move islands to ENGRAVE")}</option>
                <option value="warn">{tr("Warn only")}</option>
              </select>
              {setByPlanNote('bridges')}
            </label>
            {planOptions.floatingIslands === 'bridge' && (
              <>
                {!heal && (
                  <label>
                    {tr("Bridge")}{' '}
                    <CommitNumberInput
                      className="laser-short ailaser-num"
                      min={0.5}
                      max={15}
                      step={0.25}
                      data-testid="ailaser-bridge-width"
                      value={options.bridgeWidthMm}
                      key={`bw-${options.preset}`}
                      onCommit={(v) => {
                        if (v !== null && v >= 0.5 && v <= 15) patchOptions({ bridgeWidthMm: v });
                      }}
                    />{' '}
                    mm
                  </label>
                )}
                <label>
                  {heal ? tr("Bridges per island") : tr("Count")}{' '}
                  <select
                    data-testid="ailaser-bridge-count"
                    value={String(options.bridgeCount)}
                    onChange={(e) => patchOptions({ bridgeCount: e.target.value === '1' ? 1 : 2 })}
                  >
                    <option value="1">1</option>
                    <option value="2">2</option>
                  </select>
                </label>
                {/* Checkbox and its explanation wrap as one unit, so the explanation never lands on another row (bank-f-051-01). */}
                <span className="ailaser-hold-group">
                  <label
                    className="laser-rule"
                    title={tr("Islands that cannot reach the edge of the hole get a bridge to a neighbouring island that is already held.")}
                  >
                    <input
                      type="checkbox"
                      data-testid="ailaser-hold-inner-islands"
                      aria-describedby="ailaser-hold-inner-islands-hint"
                      checked={options.holdInnerIslands === true}
                      onChange={(e) => patchOptions({ holdInnerIslands: e.target.checked })}
                    />
                    <span>{tr("Hold inner islands via neighbours")}</span>
                  </label>
                  <span id="ailaser-hold-inner-islands-hint" className="ailaser-rule-hint" data-testid="ailaser-hold-inner-islands-hint">
                    {tr("Only for islands that cannot reach the edge of the hole, such as the middle of a grid.")}
                  </span>
                </span>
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
              <span>{tr("Ignore hidden layers")}</span>
            </label>
            {!heal && (
              <label className="laser-rule">
                <input
                  type="checkbox"
                  data-testid="ailaser-remove-dups"
                  checked={options.removeDuplicates}
                  onChange={(e) => patchOptions({ removeDuplicates: e.target.checked })}
                />
                <span>{tr("Remove duplicates")}</span>
              </label>
            )}
            <label className="laser-rule">
              <input
                type="checkbox"
                data-testid="ailaser-repair-self"
                checked={options.repairSelfIntersections}
                onChange={(e) => patchOptions({ repairSelfIntersections: e.target.checked })}
              />
              <span>{tr("Repair self-X")}</span>
            </label>
            <label className="laser-rule">
              <input
                type="checkbox"
                data-testid="ailaser-inside-first"
                checked={options.insideFirstOrder}
                onChange={(e) => patchOptions({ insideFirstOrder: e.target.checked })}
              />
              <span>{tr("Holes first")}</span>
            </label>
          </div>
        </div>
      ),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [configKey, outputKey, columns, process, renderDetails, renderHealPanel, heal, options, planOptions, plan, fit, fitNonce, da, showChanges, hiddenKinds, smoothedTouched, focus, staleKerfCount, kerfRowCurrent, drawingCheck],
  );

  return (
    <>{fillDialog}<BatchFileStudio<AiLaserItemResult>
      operation={operation}
      onSelectionChange={onSelectionChange}
      sourceNotice={doc.isoLinks?.length ? isoCutNotice(uiLang) : undefined}
      initialSources={studioSources}
      uiLang={uiLang}
      onClose={onClose}
      onDownload={onDownload}
      onLog={onLog}
      onPeekChange={props.onPeekChange}
      peeking={props.peeking}
      onUndo={props.onUndo}
      onRedo={props.onRedo}
      drawingToken={props.doc.entities}
      notice={props.notice}
    /></>
  );
}
