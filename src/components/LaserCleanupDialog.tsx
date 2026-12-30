import { isoCutNotice } from '@core/isoLinkText';
import { commandHistoryLine } from '@core/commandDisplay';
import { renderHistoryText } from '@core/historyMessage';
import { cutPathCounts, cutPathSummary } from '../libs/laser/auditCutPaths';
import { usePanelState } from './panelUndo';
/**
 * LASERCLEAN — "DXF Laser Cleanup" studio: clean one drawing or a batch of 100+ DXF/DWG files so
 * they are ready for laser cutting. Built on the shared BatchFileStudio (src/components/batch/).
 */
import { useFillPrompt } from './FillChoice';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CadDocument } from '@core/index';
import { BatchFileStudio, type BatchColumn, type BatchOperation, type BatchPreviewViewport } from './batch/BatchFileStudio';
import { batchItemOutputName, type BatchItem, type BatchSource } from '../libs/batch/batchModel';
import { appendLaserCleanupToDocument } from '../libs/batch/batchApply';
import { importUnitsNoteLine, parseExternalCadFileForNesting } from './nestingFileLoader';
import {
  BUILTIN_LASER_PROFILES,
  LASER_RULES,
  prepareLaserApply,
  cleanDocumentForLaser,
  collectLaserSourceLayers,
  cloneLaserProfile,
  laserWritable,
  getDefaultLaserProfile,
  laserCleanupConfigKey,
  planLaserCleanupApply,
  sanitizeLaserProfile,
  writeLaserDxf,
  type LaserBendNotesChoice,
  type LaserCategory,
  type LaserCleanupProfile,
  type LaserLayerChoice,
  type LaserEngraveTextChoice,
  type LaserOutputOptions,
  type LaserCleanupResult,
  type LaserRuleId,
} from '../libs/laser/laserCleanup';
import { laserCleanApplySummary } from '../libs/laser/laserCleanSummary';
import { readerUnitsMessage } from '../libs/dxf/unitsText';
import { LC_STUDIO, laserCleanMessage, laserCountsSummary, laserRuleText, lcCount, lcText } from '../libs/laser/laserCleanText';
import { laserLayerPlanView } from '../libs/laser/laserLayerPlanView';
import { LayerRoleButtons } from './LaserLayerRoleButtons';
import { laserDrawingScope, laserNestScope, laserNestSelectionDoubles, laserNestTagsMissing, type LaserNestScope } from '../libs/laser/laserNestScope';
import { nestExportQuestionText } from '../libs/cam/nestExport';
import type { Point2D } from '@geom/index';
import { useUiI18n } from './UiLanguageContext';
import { CommitNumberInput, NumberInput } from './NumberInput';
import { trFmt, type AppLanguage } from '@core/i18n';
import { filterByLayerName } from '@core/layerFilter';

const PROFILE_STORE_KEY = 'desk2d.laserCleanup.profiles.v1';
const ACTIVE_PROFILE_KEY = 'desk2d.laserCleanup.activeProfile.v1';

interface LaserItemResult {
  input?: ReturnType<typeof cutPathCounts>;
  res?: LaserCleanupResult;
  sourceLayers: ReadonlyMap<string, { name: string }>;
}

interface DrawingSourceData {
  doc: CadDocument;
  /** The objects the user picked before opening the studio (empty: none). */
  selected: ReadonlySet<string>;
  /** Packed parts after 2D Nesting (no selection): cleaned »Sheets only« unless the user chooses Whole drawing. */
  nest: LaserNestScope | null;
  /** Originals picked together with their packed copies, and the remnant, when the user picked the objects. */
  doubles: { doubled: number; stock: number } | null;
  /** Nest sheets without their tags (a DXF or DWG opened again): said, never guessed. */
  tagsMissing: boolean;
}

/**
 * What the open drawing's cutting file holds after 2D Nesting: the Sheets only / Whole drawing choice in the same words
 * as Export DXF, the number of parts and what is left out; for a selection, the parts it holds twice.
 */
function LaserNestNotice({ data, sheetsOnly, onChange }: { data: DrawingSourceData; sheetsOnly: boolean; onChange: (v: boolean) => void }) {
  const { lang } = useUiI18n();
  if (data.selected.size > 0) {
    const d = data.doubles;
    if (!d || (d.doubled === 0 && d.stock === 0)) return null;
    return (
      <div className="file-action-notice warning" role="status" data-testid="laser-nest-selection">
        {d.doubled > 0 && <div>{lcCount(d.doubled, ...LC_STUDIO.nestSelectionDoubled, lang)}</div>}
        {d.stock > 0 && <div>{lcText(LC_STUDIO.nestSelectionRemnant, lang)}</div>}
      </div>
    );
  }
  const nest = data.nest;
  if (nest && (nest.info.ask || nest.leftOut.remnant > 0)) {
    const text = nestExportQuestionText(nest.info, lang);
    const left = [
      nest.info.originals > 0 ? lcCount(nest.info.originals, ...LC_STUDIO.nestLeftOriginals, lang) : '',
      nest.leftOut.sheets > 0 ? lcCount(nest.leftOut.sheets, ...LC_STUDIO.nestLeftFrames, lang) : '',
      nest.leftOut.remnant > 0 ? lcText(LC_STUDIO.nestLeftRemnant, lang) : '',
    ].filter(Boolean);
    return (
      <div className="file-action-notice warning" role="group" aria-label={text.title} data-testid="laser-nest-choice">
        {(nest.info.doubled || nest.info.sheetMarks > 0) && <div>{text.message}</div>}
        <label className="check-inline">
          <input type="radio" name="laser-nest" data-testid="laser-nest-sheets" checked={sheetsOnly} onChange={() => onChange(true)} />
          {text.sheets}
        </label>
        <label className="check-inline">
          <input type="radio" name="laser-nest" data-testid="laser-nest-whole" checked={!sheetsOnly} onChange={() => onChange(false)} />
          {text.whole}
        </label>
        {sheetsOnly && (
          <div className="prop-hint" data-testid="laser-nest-detail">
            {lcCount(nest.info.packedParts, ...LC_STUDIO.nestCleaned, lang)}
            {left.length > 0 && ` ${lcText(LC_STUDIO.nestLeftOut, lang, { list: left.join(', ') })}`} {lcText(LC_STUDIO.nestApplyNote, lang)}
          </div>
        )}
      </div>
    );
  }
  if (data.tagsMissing) {
    return (
      <div className="file-action-notice warning" role="status" data-testid="laser-nest-tags-missing">
        {lcText(LC_STUDIO.nestTagsMissing, lang)}
      </div>
    );
  }
  return null;
}

/** What Apply to Drawing leaves for the user to check: selected and shown after the studio closes. */
export interface LaserCleanupLeftovers {
  /** Use the approved paths and format for the result bar. Null means no writable path. */
  cleanedCopy?: { format: string; download: () => void } | null;
  /** Drawing ids of the open contours and overlapping objects (after the apply). */
  ids: string[];
  /** Free ends of the open contours. */
  openEnds: Point2D[];
}

export interface LaserCleanupDialogProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  onApplyDoc: (updater: (d: CadDocument) => CadDocument, logMsg: string, leftovers: LaserCleanupLeftovers) => void;
  onDownload: (blob: Blob, fileName: string) => void;
  onLog: (msg: string) => void;
  onClose: () => void;
}

function loadCustomProfiles(): LaserCleanupProfile[] {
  try {
    const raw = window.localStorage.getItem(PROFILE_STORE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown[];
    return Array.isArray(arr) ? arr.map(sanitizeLaserProfile).filter((p): p is LaserCleanupProfile => p !== null) : [];
  } catch {
    return [];
  }
}

function saveCustomProfiles(list: LaserCleanupProfile[]): void {
  try {
    window.localStorage.setItem(PROFILE_STORE_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable — profiles live for this session only */
  }
}

function loadInitialProfile(custom: LaserCleanupProfile[]): LaserCleanupProfile {
  try {
    const id = window.localStorage.getItem(ACTIVE_PROFILE_KEY);
    const found = [...BUILTIN_LASER_PROFILES, ...custom].find((p) => p.id === id);
    if (found) return cloneLaserProfile(found);
  } catch {
    /* ignore */
  }
  return getDefaultLaserProfile();
}

const CAT_COLORS: Record<LaserCategory | 'keep' | 'engrave', string> = {
  keep: 'var(--text-main)',
  engrave: '#34d399',
  titleblock: '#a78bfa',
  text: '#f472b6',
  dimension: '#38bdf8',
  bend: '#fb923c',
  countersink: '#facc15',
  thread: '#4ade80',
  centerline: '#22d3ee',
  hatch: '#94a3b8',
  construction: '#64748b',
  duplicates: '#f87171',
  tiny: '#f87171',
  custom: '#e879f9',
  unsupported: '#ef4444',
};

const OTHER_CATS: LaserCategory[] = ['construction', 'duplicates', 'tiny', 'custom', 'unsupported'];

type PreviewFit = 'sheet' | 'part';

/** Memoised: the list re-renders on every queue tick / note keystroke, results stay the same objects. */
/** Largest join tolerance (mm) the studio takes. */
const LASER_MAX_TOLERANCE_MM = 1;

/**
 * Join tolerance (mm). The preview follows while you type (after a short pause, so 100 files are not re-processed on
 * every key). A value above the limit is never cut short silently: the limit is used and the field says so
 * (laserclean-rester-01, K4).
 */
function LaserToleranceInput({ value, lang, onChange }: { value: number; lang: AppLanguage; onChange: (mm: number) => void }) {
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<number | null>(null);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const v = pending.current;
    pending.current = null;
    if (v !== null) changeRef.current(v);
  }, []);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const show = (n: number) => String(Math.round(n * 1e6) / 1e6);
  return (
    <>
      <NumberInput
        className="laser-short"
        data-testid="laser-tolerance"
        min={0}
        max={LASER_MAX_TOLERANCE_MM}
        step={0.001}
        value={value}
        aria-describedby={notice ? 'laser-tolerance-limit' : undefined}
        onChange={(e) => {
          const typed = Number(e.target.value);
          if (!Number.isFinite(typed) || typed < 0) return;
          const mm = Math.min(typed, LASER_MAX_TOLERANCE_MM);
          setNotice(typed > LASER_MAX_TOLERANCE_MM
            ? trFmt('Max {max} mm: {typed} mm was changed to {max} mm.', { max: show(LASER_MAX_TOLERANCE_MM), typed: show(typed) }, lang)
            : null);
          pending.current = mm;
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(flush, 250);
        }}
        onBlur={flush}
        onKeyDown={(e) => {
          if (e.key === 'Enter') flush();
        }}
      />{' '}
      mm
      {notice && (
        <span id="laser-tolerance-limit" className="laser-tolerance-limit" role="status" data-testid="laser-tolerance-limit">
          {notice}
        </span>
      )}
    </>
  );
}

function laserFrame(result: LaserCleanupResult, fit: PreviewFit) {
  const bb = (fit === 'part' ? result.preview.cutBBox : null) ?? result.preview.bbox;
  if (!bb) return null;
  const w = Math.max(bb.maxX - bb.minX, 1e-6);
  const h = Math.max(bb.maxY - bb.minY, 1e-6);
  const pad = Math.max(w, h) * 0.04;
  return { width: w + 2 * pad, height: h + 2 * pad, bb, pad, dot: Math.max(w, h) * 0.008 };
}

const LaserPreviewSvg = React.memo(function LaserPreviewSvg({
  result,
  side,
  fit,
  thumb = false,
  viewport,
  activeLayer,
}: {
  result: LaserCleanupResult;
  side: 'before' | 'after';
  fit: PreviewFit;
  thumb?: boolean;
  viewport?: BatchPreviewViewport;
  activeLayer?: string | null;
}) {
  const { tr, lang } = useUiI18n();
  // Both sides always share one view box so side-by-side and the slider stay aligned.
  const layer = activeLayer == null ? undefined : result.preview.layers.get(activeLayer);
  const paths = side === 'before' ? result.preview.before : result.preview.after;
  // Only the view box and open-end marker size change during a gesture.
  const geometry = useMemo(() => paths.map((p, i) => (
    <path
      key={`${p.cat}-${i}`}
      d={p.d}
      data-cat={p.cat}
      stroke={CAT_COLORS[p.cat]}
      strokeWidth={p.cat === 'keep' ? 1.4 : 1}
      strokeOpacity={side === 'before' && layer?.path ? 0.22 : p.cat === 'keep' || side === 'after' ? 1 : 0.75}
      strokeDasharray={(side === 'before' && p.cat !== 'keep') || (side === 'after' && p.cat === 'bend') ? '4 3' : undefined}
      vectorEffect="non-scaling-stroke"
    />
  )), [paths, side, layer]);
  const frame = laserFrame(result, fit);
  if (!frame) return <div className="bfs-preview-empty bfs-dim">{tr("Nothing to draw.")}</div>;
  const { width, height, bb, pad } = frame;
  let viewBox = [bb.minX - pad, -(bb.maxY + pad), width, height].join(' ');
  let dotR = frame.dot;
  if (!thumb && viewport && viewport.aspect > 0.05) {
    const viewW = Math.max(width, height * viewport.aspect) / viewport.zoom;
    const viewH = viewW / viewport.aspect;
    const cx = (bb.minX + bb.maxX) / 2 + viewport.panX * width;
    const cy = (bb.minY + bb.maxY) / 2 + viewport.panY * height;
    viewBox = [cx - viewW / 2, -cy - viewH / 2, viewW, viewH].join(' ');
    dotR = Math.min(viewW, viewH) * 0.011;
  }
  return (
    <svg viewBox={viewBox} preserveAspectRatio="xMidYMid meet" role="img" aria-label={lcText(side === 'before' ? LC_STUDIO.beforeAria : LC_STUDIO.afterAria, lang)} data-paths={paths.length}>
      <g transform="scale(1,-1)" fill="none" strokeLinejoin="round" strokeLinecap="round">
        {geometry}
        {side === 'after' && result.preview.uncertain && result.uncertainChoice === null && (
          <path d={result.preview.uncertain} stroke="#f59e0b" strokeWidth={3} vectorEffect="non-scaling-stroke" data-testid={thumb ? undefined : 'laser-uncertain-bend'} />
        )}
        {side === 'before' && layer?.path && (
          <path d={layer.path} stroke="#f59e0b" strokeWidth={2.5} vectorEffect="non-scaling-stroke" data-testid="laser-layer-geometry" />
        )}
        {side === 'after' &&
          result.preview.openEnds.map((pt, i) => (
            <circle key={i} cx={pt.x} cy={pt.y} r={dotR} fill="#ef4444" data-testid={thumb ? undefined : 'laser-open-end'} />
          ))}
      </g>
    </svg>
  );
});

/**
 * Which layers are cut, engraved, kept as bend lines or left out — for the open drawing or the whole batch, always in
 * view above the file list, so Save never cuts a layer the user has not seen (laser-lagnavne-01, K3).
 */
function LaserLayerPlan({
  items, out, removedLayers, choose, engraveText, chooseEngraveText,
}: {
  items: readonly BatchItem<LaserItemResult>[];
  out: LaserOutputOptions;
  removedLayers: ReadonlySet<string>;
  choose: (key: string, role: LaserLayerChoice | 'remove') => void;
  engraveText: LaserEngraveTextChoice;
  chooseEngraveText: (choice: LaserEngraveTextChoice) => void;
}) {
  const { lang, tr } = useUiI18n();
  const view = useMemo(
    () => laserLayerPlanView(items.flatMap((it) => (it.result?.res ? [it.result.res.layerPlan] : [])), out, removedLayers),
    [items, out, removedLayers],
  );
  const engravedText = useMemo(() => items.reduce((sum, it) => {
    const t = it.result?.res?.engraveText;
    return t ? { removed: sum.removed + t.removed, kept: sum.kept + t.kept } : sum;
  }, { removed: 0, kept: 0 }), [items]);
  if (view.rows.length === 0) return null;
  const unknown = new Set(view.unknown);
  const names = (list: string[]) => list.join(', ');
  return (
    <div className="laser-layer-plan" data-testid="laser-layer-plan" role="group" aria-label={lcText(LC_STUDIO.planAria, lang)}>
      {/* Short lists share a line; a long one wraps onto its own. */}
      <div className="laser-plan-groups">
        {view.cut.length > 0 && (
          <span data-testid="laser-plan-cut">
            {lcText(LC_STUDIO.planCut, lang, { layers: names(view.cut.map((n) => (unknown.has(n.toLowerCase()) ? `${n} ⚠` : n))) })}
          </span>
        )}
        {view.engrave.length > 0 && <span data-testid="laser-plan-engrave">{lcText(LC_STUDIO.planEngrave, lang, { layers: names(view.engrave) })}</span>}
        {view.bend.length > 0 && <span data-testid="laser-plan-bend">{lcText(LC_STUDIO.planBend, lang, { layers: names(view.bend) })}</span>}
        {view.removed.length > 0 && <span data-testid="laser-plan-removed">{lcText(LC_STUDIO.planRemoved, lang, { layers: names(view.removed) })}</span>}
        {view.rows.some(r => r.plotBlocked) && <span data-testid="laser-plan-plot">{lcText(LC_STUDIO.plotFirst, lang)}</span>}
      </div>
      {view.rows.filter((r) => unknown.has(r.key)).map((r) => (
        <div key={r.key} className="laser-plan-unknown" data-testid="laser-plan-unknown" data-layer={r.name}>
          <span>⚠ {lcText(LC_STUDIO.planUnknown, lang, { name: r.name })}</span>{' '}
          <LayerRoleButtons name={r.name} layerKey={r.key} role={r.role} choose={choose} />
        </div>
      ))}
      {engravedText.removed + engravedText.kept > 0 && (
        <div className="laser-plan-engrave-text" data-testid="laser-plan-engrave-text" data-choice={engraveText}>
          <span>
            {engravedText.removed > 0
              ? lcCount(engravedText.removed, ...LC_STUDIO.planEngraveTextRemoved, lang)
              : lcCount(engravedText.kept, ...LC_STUDIO.planEngraveTextKept, lang)}
          </span>{' '}
          <span className="bfs-seg" role="group" aria-label={lcText(LC_STUDIO.planEngraveTextAria, lang)}>
            {(['keep', 'remove'] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                className={`bfs-seg-btn ${engraveText === choice ? 'active' : ''}`}
                aria-pressed={engraveText === choice}
                data-testid={`laser-engrave-text-${choice}`}
                onClick={() => chooseEngraveText(choice)}
              >
                {lcText(choice === 'keep' ? LC_STUDIO.planEngraveTextKeep : LC_STUDIO.planEngraveTextRemove, lang)}
              </button>
            ))}
          </span>
        </div>
      )}
      {/* »Change a layer« shares its line with the notes on the saved file while it is folded. */}
      <div className="laser-plan-foot">
      {view.merged && <span className="bfs-dim" data-testid="laser-plan-merged">{lcText(LC_STUDIO.planMerged, lang, { layer: out.layerName || 'CUT' })}</span>}
      {view.renamed.map((r) => (
        <span key={r.name} className="bfs-dim" data-testid="laser-plan-renamed">{lcText(LC_STUDIO.planRenamed, lang, { name: r.name, file: r.file })}</span>
      ))}
      <details className="laser-plan-change" data-testid="laser-plan-change">
        <summary>{lcText(LC_STUDIO.planChange, lang)}</summary>
        <ul>
          {view.rows.map((r) => (
            <li key={r.key} data-testid="laser-plan-row" data-layer={r.name}>
              <span title={r.name}>{r.name}</span>
              {r.plotBlocked && r.role === null && !r.bend
                ? <span>{tr('Plot off')}</span>
                : <LayerRoleButtons name={r.name} layerKey={r.key} role={r.role} choose={choose} />}
            </li>
          ))}
        </ul>
      </details>
      </div>
    </div>
  );
}

function BatchLayers({
  items, activeLayer, removedLayers, selectLayer, toggleLayer, resetRemovals,
}: {
  items: readonly BatchItem<LaserItemResult>[];
  activeLayer: string | null;
  removedLayers: ReadonlySet<string>;
  selectLayer: (layer: string | null) => void;
  toggleLayer: (layer: string) => void;
  resetRemovals: () => void;
}) {
  const { tr, lang } = useUiI18n();
  const layers = useMemo(() => {
    const used = new Map<string, { name: string; count: number }>();
    for (const item of items) {
      for (const [key, layer] of item.result?.sourceLayers ?? []) {
        const entry = used.get(key);
        if (entry) entry.count += 1;
        else used.set(key, { name: layer.name, count: 1 });
      }
    }
    return [...used].sort((a, b) => a[1].name.localeCompare(b[1].name, undefined, { numeric: true }));
  }, [items]);
  const [query, setQuery] = useState('');
  if (!items.length) return null;
  return (
    <>
    <details className="laser-batch-layers" data-testid="laser-batch-layers">
      <summary>{tr("Batch layers (")}{layers.length}){removedLayers.size > 0 && ` · ${lcText(LC_STUDIO.setToRemove, lang, { count: removedLayers.size })}`}</summary>
      <p className="bfs-dim">{tr("Select a layer to highlight matching files and its geometry in Before. Remove affects every matching file in this batch.")}</p>
      {(layers.length > 0 || activeLayer !== null || removedLayers.size > 0) && (
        <div className="laser-layer-tools">
          <input type="search" className="bfs-search" aria-label={tr("Search batch layers")} placeholder={tr("Search layers…")} title={tr("Begins with the text. * stands for any characters, ? for one character.")} value={query} onChange={(event) => setQuery(event.target.value)} />
          {activeLayer !== null && <button type="button" className="mini-btn" onClick={() => selectLayer(null)}>{tr("Clear highlight")}</button>}
          {removedLayers.size > 0 && <button type="button" className="mini-btn" onClick={resetRemovals}>{tr("Reset removals")}</button>}
        </div>
      )}
      <ul className="laser-layer-list">
        {filterByLayerName(layers, query, ([, { name }]) => name).map(([key, { name, count }]) => (
          <li key={key}>
            <button type="button" className={`mini-btn ${activeLayer === key ? 'accent' : ''}`} aria-pressed={activeLayer === key}
              onClick={() => selectLayer(activeLayer === key ? null : key)} title={name}>
              <span>{name}</span> <small>{trFmt(count === 1 ? '1 file' : '{count} files', { count }, lang, 'batch')}</small>
            </button>
            <label>
              <input type="checkbox" checked={removedLayers.has(key)} aria-label={lcText(LC_STUDIO.removeLayer, lang, { name })} onChange={() => toggleLayer(key)} />
              {tr("Remove")}
            </label>
          </li>
        ))}
      </ul>
      {layers.length === 0 && <p className="bfs-dim">{tr("Layer names appear as drawings are read.")}</p>}
      {items.some((item) => item.status === 'error' && !item.result) &&
        <p className="bfs-dim">{tr("Files that could not be read are missing from the layer list.")}</p>}
    </details>
    <label className="laser-category-columns">
      <input type="checkbox" /> {tr("Show category columns")}
    </label>
    </>
  );
}

const OPEN_COLUMN: BatchColumn<LaserItemResult> = {
  id: 'open',
  header: LC_STUDIO.columns.open[0],
  title: LC_STUDIO.columns.open[1],
  align: 'right',
  value: (it) => it.result?.res?.openContours ?? null,
  render: (it) => {
    if (!it.result?.res) return '';
    const v = it.result.res.openContours;
    return v > 0 ? <span className="bfs-err-text">{v}</span> : <span className="bfs-dim">0</span>;
  },
};

/** Commit a text/number field on Enter (blur runs the same validation). */
const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
  if (e.key === 'Enter') e.currentTarget.blur();
};

/** Pause after the last key before a layer field re-cleans the files (one run per pause, not per key). */
const LIVE_FIELD_DELAY_MS = 400;

/**
 * A layer-pattern field that applies while you type: after a short pause, and at once on Enter or when you leave it.
 * The open drawing is cleaned again once per pause, never for every key (laser-keep-felt-01).
 */
function LiveLayerField({ value, onCommit, ...input }: { value: string; onCommit: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'onKeyDown'>) {
  const [text, setText] = useState(value);
  const timer = useRef<number | null>(null);
  const committed = useRef(value);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const flush = (v: string) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    if (v === committed.current) return;
    committed.current = v;
    commitRef.current(v);
  };
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);
  return (
    <input
      {...input}
      type="text"
      value={text}
      onChange={(e) => {
        const v = e.target.value;
        setText(v);
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => flush(v), LIVE_FIELD_DELAY_MS);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') flush(e.currentTarget.value);
      }}
      onBlur={(e) => flush(e.target.value)}
    />
  );
}

function otherCount(r: LaserCleanupResult): number {
  return OTHER_CATS.reduce((s, c) => s + r.counts[c], 0);
}

const CORRECT_UNITS = 'correct-source-units-mm';
/** Per-file answer for objects on a bend layer that are not straight lines ('bend' | 'cut'). */
const BEND_CHOICE = '_bendChoice';
/** Per-file choice for the bend notes that go with kept bend lines ('keep' is the default, 'remove'). */
const BEND_NOTES = '_bendNotes';
const PLOT_PERMISSION = '_allowPlotOff:';

/** Undecided objects on a bend layer: Save and Apply wait for the user's choice. */
const bendChoicePending = (r: LaserCleanupResult | undefined): boolean => Boolean(r && r.uncertainBends.length > 0 && r.uncertainChoice === null);

function canWriteCleaned(r: LaserCleanupResult | undefined, { format }: LaserOutputOptions) {
  return Boolean(r?.kept.some(e => laserWritable(e, format)) ||
    r?.engraveItems?.some(b => laserWritable(b.entity, format) || b.entity.type === 'mtext'));
}

function cleanedDxf(item: BatchItem<LaserItemResult>, result: LaserCleanupResult, output: LaserOutputOptions) {
  const stem = batchItemOutputName(item).replace(/\.[^.]+$/, '');
  const { text } = writeLaserDxf(result, output, stem);
  return { fileName: `${stem}_laser.dxf`, bytes: new TextEncoder().encode(text), mimeType: 'application/dxf' };
}

function withCorrectedUnits(doc: CadDocument): CadDocument {
  const { unsupportedSourceUnits: _reason, unsupportedSourceUnitsCode: _code, importUnitsNote: _note, ...settings } = doc.settings;
  return { ...doc, settings: { ...settings, units: 'mm' } };
}

export function LaserCleanupDialog(props: LaserCleanupDialogProps): React.ReactElement {
  const { tr, lang } = useUiI18n();
  const { doc, selectedIds, onApplyDoc, onDownload, onLog, onClose } = props;
  // The engine writes English warnings and notes (MCP reads them too). The studio shows them in the UI language.
  const langRef = useRef(lang);
  langRef.current = lang;
  const [customProfiles, setCustomProfiles] = useState<LaserCleanupProfile[]>(loadCustomProfiles);
  const [profile, setProfile] = usePanelState<LaserCleanupProfile>(() => loadInitialProfile(customProfiles));
  const [baseProfileId, setBaseProfileId] = usePanelState(profile.id);
  const [newProfileName, setNewProfileName] = useState('');
  // Parsed source documents per item. Errors are never cached, so "Retry failed files" re-reads.
  const { askFill, fillDialog } = useFillPrompt(true);
  const parsedCache = useRef(new Map<string, { doc: CadDocument; warnings: string[] }>());
  const [fit, setFit] = useState<PreviewFit>('sheet');
  const [activeLayer, setActiveLayer] = useState<string | null>(null);
  const [removedLayers, setRemovedLayers] = usePanelState<ReadonlySet<string>>(() => new Set());
  // The user's role for a layer, for every file in the batch (Leave out is a removal above).
  const [layerChoices, setLayerChoices] = usePanelState<ReadonlyMap<string, LaserLayerChoice>>(() => new Map());
  // Texts on engraving layers (a part number on GRABADO): engraved with their layer, or removed by the Texts rule.
  const [engraveText, setEngraveText] = usePanelState<LaserEngraveTextChoice>('keep');
  // After 2D Nesting the open drawing is cleaned »Sheets only« (the packed parts) unless the user chooses Whole drawing.
  const [nestSheetsOnly, setNestSheetsOnly] = usePanelState(true);
  const chooseLayerRole = useCallback((key: string, role: LaserLayerChoice | 'remove') => {
    setLayerChoices((cur) => {
      const next = new Map(cur);
      if (role === 'remove') next.delete(key);
      else next.set(key, role);
      return next;
    });
    setRemovedLayers((cur) => {
      const next = new Set(cur);
      if (role === 'remove') next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const allProfiles = useMemo(() => [...BUILTIN_LASER_PROFILES, ...customProfiles], [customProfiles]);
  const baseProfile = allProfiles.find((p) => p.id === baseProfileId);
  const modified = !baseProfile || JSON.stringify({ ...baseProfile, builtIn: undefined, name: '' }) !== JSON.stringify({ ...profile, builtIn: undefined, name: '' });

  const patchProfile = (patch: Partial<LaserCleanupProfile>) => setProfile((p) => ({ ...p, ...patch }));
  const setRule = (id: LaserRuleId, on: boolean) => setProfile((p) => ({ ...p, rules: { ...p.rules, [id]: on } }));

  const selectProfile = (id: string) => {
    const found = allProfiles.find((p) => p.id === id);
    if (!found) return;
    setProfile(cloneLaserProfile(found));
    setBaseProfileId(found.id);
    try {
      window.localStorage.setItem(ACTIVE_PROFILE_KEY, found.id);
    } catch {
      /* ignore */
    }
  };

  const saveAsProfile = () => {
    const name = newProfileName.trim();
    if (!name) return;
    const existing = customProfiles.find((p) => p.name.toLowerCase() === name.toLowerCase());
    const id = existing?.id ?? `custom-${Date.now().toString(36)}`;
    const saved: LaserCleanupProfile = { ...cloneLaserProfile(profile), id, name, builtIn: false };
    const next = existing ? customProfiles.map((p) => (p.id === id ? saved : p)) : [...customProfiles, saved];
    setCustomProfiles(next);
    saveCustomProfiles(next);
    setProfile(saved);
    setBaseProfileId(id);
    setNewProfileName('');
    try {
      window.localStorage.setItem(ACTIVE_PROFILE_KEY, id);
    } catch {
      /* ignore */
    }
    onLog(`LASERCLEAN: Saved profile "${name}".`);
  };

  const deleteProfile = () => {
    const target = customProfiles.find((p) => p.id === baseProfileId);
    if (!target) return;
    const next = customProfiles.filter((p) => p.id !== target.id);
    setCustomProfiles(next);
    saveCustomProfiles(next);
    selectProfile(BUILTIN_LASER_PROFILES[0].id);
    onLog(`LASERCLEAN: Deleted profile "${target.name}".`);
  };

  // ---- initial source: the open drawing (or the selection when noun-first) ----
  const [wholeDrawing, setWholeDrawing] = usePanelState(false);
  const [snapshot] = useState(() => ({
    doc, picked: new Set(doc.entities.filter(e => selectedIds.has(e.id)).map(e => e.id)),
  }));
  const drawingSource = useMemo<Extract<BatchSource, { kind: 'custom' }> | undefined>(() => {
    const { doc, picked } = snapshot;
    if (doc.entities.length === 0) return;
    // Explicitly choosing all also includes originals after nesting. Keep the
    // same duplicate-cut warning as if the user selected everything on canvas.
    const selected = wholeDrawing ? new Set(doc.entities.map(e => e.id)) : picked;
    const label = selected.size > 0 && !wholeDrawing
      ? trFmt('Selection ({v0}) — {v1}', { v0: selected.size, v1: doc.name }, lang)
      : trFmt('Current drawing — {v0}', { v0: doc.name }, lang);
    const data: DrawingSourceData = {
      doc,
      selected,
      nest: selected.size > 0 ? null : laserNestScope(doc),
      doubles: selected.size > 0 ? laserNestSelectionDoubles(doc, selected) : null,
      tagsMissing: laserNestTagsMissing(doc),
    };
    // The list says »Current drawing — Tegning1«; the saved file is named after the drawing (Tegning1_laser.dxf).
    return { kind: 'custom', label, outputName: `${doc.name || 'Drawing1'}.dxf`, data };
  }, [snapshot, wholeDrawing, lang]);
  const initialSources = drawingSource ? [drawingSource] : [];

  const profileRef = useRef(profile);
  profileRef.current = profile;
  const removedLayersRef = useRef(removedLayers);
  removedLayersRef.current = removedLayers;
  const layerChoicesRef = useRef(layerChoices);
  layerChoicesRef.current = layerChoices;
  const engraveTextRef = useRef(engraveText);
  engraveTextRef.current = engraveText;
  const nestSheetsOnlyRef = useRef(nestSheetsOnly);
  nestSheetsOnlyRef.current = nestSheetsOnly;

  const process = useCallback(async (item: BatchItem<LaserItemResult>) => {
    const l = langRef.current;
    let parsed: { doc: CadDocument; warnings: string[] } | { error: string } | undefined = parsedCache.current.get(item.id);
    if (!parsed) {
      if (item.source.kind === 'custom') {
        const data = item.source.data as DrawingSourceData;
        const { importUnitsNote, unsupportedSourceUnits } = data.doc.settings;
        parsed = { doc: data.doc, warnings: importUnitsNote && !unsupportedSourceUnits ? [importUnitsNoteLine(importUnitsNote)] : [] };
      } else {
        const file = item.source.file as File;
        const res = await parseExternalCadFileForNesting(file, 'mm', { keepUnsupportedUnitDeclaration: true, lang: l, askFill });
        if (!res.ok && res.unreadableDwg) return { error: res.error };
        parsed = !res.ok
          ? { error: res.error }
          : res.doc.entities.length === 0
            ? { error: lcText(LC_STUDIO.noDrawable, l) }
            : { doc: res.doc, warnings: [...res.warnings, ...(res.unitAssumed ? ['No units in file — assumed millimetres.'] : [])] };
      }
      if (!('error' in parsed)) parsedCache.current.set(item.id, parsed);
    }
    if ('error' in parsed) return { error: lcText(LC_STUDIO.readError, l, { error: readerUnitsMessage(parsed.error, l) }) };
    const badUnits = parsed.doc.settings.unsupportedSourceUnits;
    const correctUnits = Boolean(badUnits && item.overrides[CORRECT_UNITS]);
    const drawing = item.source.kind === 'custom' ? (item.source.data as DrawingSourceData) : null;
    const scopeIds = drawing ? laserDrawingScope(drawing.doc, drawing.selected, nestSheetsOnlyRef.current) : null;
    const scope = scopeIds ? new Set(scopeIds) : null;
    if (badUnits && !correctUnits) {
      return {
        result: { sourceLayers: collectLaserSourceLayers(parsed.doc, scope) } satisfies LaserItemResult,
        error: `${readerUnitsMessage(badUnits, l)} ${lcText(LC_STUDIO.unitsHint, l)}`,
      };
    }
    const source = correctUnits ? withCorrectedUnits(parsed.doc) : parsed.doc;
    const res = cleanDocumentForLaser(source, profileRef.current, {
      overrides: item.overrides,
      scopeIds: scope,
      removedLayerKeys: removedLayersRef.current,
      includePlotOffKeys: new Set(Object.keys(item.fields).filter(k => k.startsWith(PLOT_PERMISSION) && item.fields[k] === 'yes')
        .map(k => k.slice(PLOT_PERMISSION.length))),
      layerChoices: layerChoicesRef.current,
      engraveText: engraveTextRef.current,
      uncertainBends: item.fields[BEND_CHOICE] === 'bend' || item.fields[BEND_CHOICE] === 'cut' ? item.fields[BEND_CHOICE] : undefined,
      bendNotes: item.fields[BEND_NOTES] === 'remove' ? 'remove' : 'keep',
    });
    const warnings = [...parsed.warnings];
    if (badUnits) warnings.push('Unit declaration corrected to millimetres for this file. Coordinates were used at their original values.');
    return { result: { res, input: cutPathCounts(source, scopeIds), sourceLayers: res.preview.layers }, warnings: [...warnings, ...res.warnings].map((w) => laserCleanMessage(w, l)) };
  }, []);

  const num = (fn: (r: LaserCleanupResult) => number) => (it: BatchItem<LaserItemResult>) => (it.result?.res ? fn(it.result.res) : null);
  const columns = useMemo<BatchColumn<LaserItemResult>[]>(() => {
    const c = (id: string, header: string, title: string, fn: (r: LaserCleanupResult) => number): BatchColumn<LaserItemResult> => ({
      id,
      header: tr(header, 'laserClean'),
      title: tr(title, 'laserClean'),
      align: 'right',
      value: num(fn),
      render: (it) => {
        const v = it.result?.res ? fn(it.result.res) : null;
        return v === null ? '' : v === 0 ? <span className="bfs-dim">0</span> : v;
      },
    });
    return [
      {
        id: 'thumb',
        header: tr(LC_STUDIO.columns.thumb[0], 'laserClean'),
        title: tr(LC_STUDIO.columns.thumb[1], 'laserClean'),
        align: 'center',
        sortable: false,
        value: () => null,
        render: (it) =>
          it.result?.res ? (
            <span className="laser-thumb" aria-hidden="true">
              <LaserPreviewSvg result={it.result.res} side="after" fit="part" thumb />
            </span>
          ) : null,
      },
      c('kept', 'Cut', 'Cut objects kept (after joining)', (r) => r.kept.length),
      c('removed', 'Removed', 'Total objects removed', (r) => r.removedTotal),
      { ...OPEN_COLUMN, header: tr(OPEN_COLUMN.header, 'laserClean'), title: tr(OPEN_COLUMN.title ?? '', 'laserClean') },
      c('titleblock', 'Title', 'Title block & frame', (r) => r.counts.titleblock),
      c('text', 'Text', 'Texts & attributes', (r) => r.counts.text),
      c('dimension', 'Dim', 'Dimensions & leaders', (r) => r.counts.dimension),
      c('bend', 'Bend', 'Bend lines', (r) => r.counts.bend),
      c('countersink', 'CSK', 'Countersink symbols', (r) => r.counts.countersink),
      c('thread', 'Thread', 'Thread markings', (r) => r.counts.thread),
      c('centerline', 'CL', 'Centre lines & marks', (r) => r.counts.centerline),
      c('hatch', 'Hatch', 'Hatches, fills & images', (r) => r.counts.hatch),
      c('other', 'Other', 'Construction, duplicates, debris, custom rules, unsupported', otherCount),
    ];
  }, [lang]);

  // Output layer/colour only affect writing, not the cleanup → no re-processing of 100 files.
  const profileKey = JSON.stringify(profile);
  // Only what changes the cleanup result: saving the same settings as a named profile (new id/name,
  // builtIn false) must not re-process the batch and wipe the review marks.
  // The language too: warnings are written in it when a file is processed.
  const configKey = `${laserCleanupConfigKey(profile, removedLayers, layerChoices, engraveText)}|${lang}|${nestSheetsOnly ? 'sheets' : 'whole'}|${wholeDrawing}`;

  const operation = useMemo<BatchOperation<LaserItemResult>>(
    () => ({
      id: 'laser-clean',
      title: lcText(LC_STUDIO.title, lang),
      emptyHint: (
        <>
          {tr("One drawing with many parts? Split it first with")} <b>{tr("Split Parts")}</b> {tr("(SPLITPARTS), save the parts as DXF files and drop them here.")}
        </>
      ),
      accept: '.dxf,.dwg,.svg,.pdf',
      acceptLabel: '.DXF · .DWG · .SVG · .PDF',
      outputExt: '.dxf',
      defaultSuffix: '_laser',
      downloadOnly: true,
      directSingleFileDownload: 'default',
      drawingSource,
      configKey,
      // Layer name / colour only change the written file: no re-processing, but earlier saves are outdated.
      outputKey: JSON.stringify(profile.output),
      rules: [
        ...LASER_RULES.map((r) => ({ id: r.id, ...laserRuleText(r, lang), defaultOn: profile.rules[r.id] })),
        {
          id: CORRECT_UNITS,
          label: lcText(LC_STUDIO.correctUnits, lang),
          description: lcText(LC_STUDIO.correctUnitsHelp, lang),
          defaultOn: false,
          visibleFor: (item) => Boolean(parsedCache.current.get(item.id)?.doc.settings.unsupportedSourceUnits),
        },
      ],
      process,
      columns,
      itemVerb: 'cleaned',
      // Only when the chosen DXF version can hold at least one kept object.
      canSave: (item) => canWriteCleaned(item.result?.res, profile.output),
      // A line that may be a bend line or a cut is never saved until the user has said which (K1).
      saveBlocker: (item) => (bendChoicePending(item.result?.res) ? lcText(LC_STUDIO.uncertainBlocker, lang) : null),
      onRemoveItems: (ids) => {
        for (const id of ids) parsedCache.current.delete(id);
      },
      // The layer overview and Batch layers never take more than part of the pane: the file list keeps its rows.
      renderListTools: (items, selected) => <div className="laser-list-tools">
        {snapshot.picked.size > 0 && snapshot.picked.size < snapshot.doc.entities.length && selected?.source.kind === 'custom' && (
          <div className="file-action-notice warning" data-testid="laser-scope">
            <span role="status">{lcText(LC_STUDIO.scope, lang, {
              picked: wholeDrawing ? snapshot.doc.entities.length : snapshot.picked.size, total: snapshot.doc.entities.length,
            })}</span>{' '}
            <button type="button" className="mini-btn" data-testid="laser-use-all" onClick={() => setWholeDrawing(!wholeDrawing)}>
              {wholeDrawing ? tr('Selection') : tr('Whole drawing')}
            </button>
          </div>
        )}
        {selected?.source.kind === 'custom' && (
          <LaserNestNotice data={selected.source.data as DrawingSourceData} sheetsOnly={nestSheetsOnly} onChange={setNestSheetsOnly} />
        )}
        <LaserLayerPlan items={items} out={profile.output} removedLayers={removedLayers} choose={chooseLayerRole} engraveText={engraveText} chooseEngraveText={setEngraveText} />
        <BatchLayers items={items} activeLayer={activeLayer} removedLayers={removedLayers}
        selectLayer={(key) => {
          setActiveLayer(key);
          if (key !== null) setFit('sheet');
        }}
        resetRemovals={() => setRemovedLayers(new Set())}
        toggleLayer={(key) => {
          setActiveLayer(key);
          setFit('sheet');
          setRemovedLayers((current) => {
            const next = new Set(current);
            if (!next.delete(key)) next.add(key);
            return next;
          });
        }} />
      </div>,
      isRowHighlighted: (item) => activeLayer !== null && Boolean(item.result?.sourceLayers.has(activeLayer)),
      previewZoomPan: true,
      previewResetKey: fit,
      getPreviewSize: item => item.result?.res ? laserFrame(item.result.res, fit) : null,
      renderPreview: (item, side, _api, viewport) => (item.result?.res ? <LaserPreviewSvg viewport={viewport} result={item.result.res} side={side} fit={fit} activeLayer={activeLayer} /> : null),
      renderDetails: (item, api) => {
        if (!item.result?.res) return null;
        const r = item.result.res;
        // Undecided objects are asked about below, not counted as bend lines yet.
        const undecided = new Set(r.uncertainChoice === null ? r.uncertainBends : []);
        const bends = r.bendLines.filter((b) => !undecided.has(b.entity));
        const bendLayers = [...new Set(bends.map((b) => b.layer))].join(', ');
        const engraves = r.engraveItems ?? [];
        const engraveLayers = [...new Set(engraves.map((b) => b.layer))].join(', ');
        const selectedLayer = activeLayer === null ? undefined : r.preview.layers.get(activeLayer);
        // The bend-note counts stand in their own choice below, not twice.
        const infoNotes = r.notes.filter((n) => !/^\d+ bend note\(s\) /.test(n));
        return (
          <div className="laser-details" data-testid="laser-details">
            {item.result.input && <div data-testid="laser-file-check">
              {tr("In the file:")} {renderHistoryText(cutPathSummary(item.result.input), lang)}
            </div>}
            {r.plotOffLayers.length > 0 && (
              <div className="laser-bend-choice" data-testid="laser-plot-off" role="group" aria-labelledby="laser-plot-permission">
                <strong id="laser-plot-permission">{lcText(LC_STUDIO.allowPlotOff, lang)}</strong>
                {r.plotOffLayers.map(name => {
                  const key = PLOT_PERMISSION + name.toLowerCase();
                  return (
                    <label key={key}>
                      <input type="checkbox" checked={item.fields[key] === 'yes'}
                        onChange={e => api.setFields({ [key]: e.target.checked ? 'yes' : undefined })} /> {name}
                    </label>
                  );
                })}
              </div>
            )}
            {activeLayer !== null && <div role="status">{selectedLayer
              ? lcText(selectedLayer.path ? LC_STUDIO.layerHighlighted : LC_STUDIO.layerNoGeometry, lang, { name: selectedLayer.name })
              : lcText(LC_STUDIO.layerNotUsed, lang)}</div>}
            <div>
              {lcCount(r.kept.length, ...LC_STUDIO.cutObjects, lang)} {lcCount(r.closedContours, ...LC_STUDIO.closed, lang)}
              {r.openContours > 0 ? <span className="bfs-err-text">, {lcCount(r.openContours, ...LC_STUDIO.open, lang)}</span> : ''}
              {r.joinedSegments > 0 ? ` · ${lcCount(r.joinedSegments, ...LC_STUDIO.joined, lang)}` : ''}
              {bends.length > 0 && (
                <span data-testid="laser-bend-count"> · {lcCount(bends.length, ...LC_STUDIO.bendLines, lang, { layers: bendLayers })}</span>
              )}
              {engraves.length > 0 && (
                <span data-testid="laser-engrave-count"> · {lcCount(engraves.length, ...LC_STUDIO.engraveItems, lang, { layers: engraveLayers })}</span>
              )}{' '}
              · {lcText(LC_STUDIO.removed, lang, { count: r.removedTotal })}{' '}
              {laserCountsSummary(r.counts, LASER_RULES, lang)}
            </div>
            {r.uncertainBends.length > 0 && (
              <div className={`laser-bend-choice${r.uncertainChoice === null ? ' bfs-err-text' : ''}`} data-testid="laser-bend-choice" role={r.uncertainChoice === null ? 'alert' : undefined}>
                <span>{lcCount(r.uncertainBends.length, ...LC_STUDIO.uncertainQuestion, lang)} {lcText(LC_STUDIO.uncertainHelp, lang)}</span>{' '}
                <span className="bfs-seg" role="group" aria-label={lcCount(r.uncertainBends.length, ...LC_STUDIO.uncertainQuestion, lang)}>
                  {(['bend', 'cut'] as const).map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      className={`bfs-seg-btn ${r.uncertainChoice === choice ? 'active' : ''}`}
                      aria-pressed={r.uncertainChoice === choice}
                      data-testid={`laser-bend-choice-${choice}`}
                      onClick={() => api.setFields({ [BEND_CHOICE]: choice })}
                    >
                      {lcText(choice === 'bend' ? LC_STUDIO.uncertainBend : LC_STUDIO.uncertainCut, lang)}
                    </button>
                  ))}
                </span>
              </div>
            )}
            {(r.bendNotes.length > 0 || r.bendNotesRemoved > 0) && (
              <div className="laser-bend-choice" data-testid="laser-bend-notes" title={lcText(LC_STUDIO.notesHelp, lang)}>
                <span>{lcText(LC_STUDIO.notesChoice, lang)}:</span>{' '}
                <span data-testid="laser-bend-notes-count">
                  {[
                    r.bendNotes.length > 0 ? lcCount(r.bendNotes.length, ...LC_STUDIO.notesKept, lang, { layers: [...new Set(r.bendNotes.map((n) => n.layer))].join(', ') }) : '',
                    r.bendNotesRemoved > 0 ? lcCount(r.bendNotesRemoved, ...LC_STUDIO.notesRemoved, lang) : '',
                  ].filter(Boolean).join(' ')}
                </span>{' '}
                <span className="bfs-seg" role="group" aria-label={lcText(LC_STUDIO.notesChoice, lang)}>
                  {(['keep', 'remove'] as const satisfies readonly LaserBendNotesChoice[]).map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      className={`bfs-seg-btn ${r.bendNotesChoice === choice ? 'active' : ''}`}
                      aria-pressed={r.bendNotesChoice === choice}
                      data-testid={`laser-bend-notes-${choice}`}
                      onClick={() => api.setFields({ [BEND_NOTES]: choice })}
                    >
                      {lcText(choice === 'keep' ? LC_STUDIO.notesKeep : LC_STUDIO.notesRemove, lang)}
                    </button>
                  ))}
                </span>
              </div>
            )}
            {infoNotes.length > 0 && (
              <ul className="laser-notes" data-testid="laser-notes">
                {infoNotes.map((n, i) => (
                  <li key={i}>ℹ {laserCleanMessage(n, lang)}</li>
                ))}
              </ul>
            )}
            <div className="laser-legend" aria-label={tr("Legend")}>
              <span className="bfs-seg" role="group" aria-label={tr("Preview zoom")}>
                <button type="button" className={`bfs-seg-btn ${fit === 'sheet' ? 'active' : ''}`} aria-pressed={fit === 'sheet'} data-testid="laser-fit-sheet" onClick={() => { setFit('sheet'); api.resetPreview?.(); }}>
                  {tr("Fit sheet")}
                </button>
                <button type="button" className={`bfs-seg-btn ${fit === 'part' ? 'active' : ''}`} aria-pressed={fit === 'part'} data-testid="laser-fit-part" onClick={() => { setFit('part'); api.resetPreview?.(); }}>
                  {tr("Fit part")}
                </button>
              </span>
              {(['keep', ...LASER_RULES.map((x) => x.id), 'custom', 'unsupported'] as Array<LaserCategory | 'keep'>)
                .filter((cat) => cat === 'keep' || r.counts[cat as LaserCategory] > 0)
                .map((cat) => (
                  <span key={cat} className="laser-legend-item">
                    <span className="laser-swatch" style={{ background: CAT_COLORS[cat] }} />
                    {cat === 'keep'
                      ? tr('cut')
                      : cat === 'custom'
                        ? lcText(LC_STUDIO.custom, lang)
                        : cat === 'unsupported'
                          ? lcText(LC_STUDIO.unsupported, lang)
                          : lcText(LASER_RULES.find((x) => x.id === cat)?.label ?? cat, lang)}
                  </span>
                ))}
              {r.bendLines.length > 0 && (
                <span className="laser-legend-item" data-testid="laser-legend-bend-kept">
                  <span className="laser-swatch laser-swatch-dash" style={{ color: CAT_COLORS.bend }} />
                  {lcText(LC_STUDIO.legendBend, lang)}
                </span>
              )}
              {(r.engraveItems?.length ?? 0) > 0 && (
                <span className="laser-legend-item" data-testid="laser-legend-engrave-kept">
                  <span className="laser-swatch" style={{ background: CAT_COLORS.engrave }} />
                  {lcText(LC_STUDIO.legendEngrave, lang)}
                </span>
              )}
            </div>
          </div>
        );
      },
      buildOutput: (item) => {
        if (!item.result?.res) return null;
        if (item.result.res.kept.length === 0 && (item.result.res.engraveItems?.length ?? 0) === 0) return null;
        return cleanedDxf(item, item.result.res, profile.output);
      },
      reportFields: (item) => {
        if (!item.result?.res) return {};
        const r = item.result.res;
        return {
          cutObjects: r.kept.length,
          closedContours: r.closedContours,
          openContours: r.openContours,
          bendLinesKept: r.bendLines.length,
          bendNotesKept: r.bendNotes.length,
          bendNotesRemoved: r.bendNotesRemoved,
          bendLayers: [...new Set(r.bendLines.map((b) => b.layer))].join(', '),
          engraveObjectsKept: r.engraveItems?.length ?? 0,
          engraveLayers: [...new Set((r.engraveItems ?? []).map((b) => b.layer))].join(', '),
          cutLayers: r.layerPlan.filter((l) => l.cut > 0).map((l) => l.name).join(', '),
          unknownCutLayers: r.layerPlan.filter((l) => l.cut > 0 && !l.byName).map((l) => l.name).join(', '),
          leftOutLayers: r.layerPlan.filter((l) => l.cut + l.engrave + l.bend === 0 && l.removed > 0).map((l) => l.name).join(', '),
          plotOffLayers: r.plotOffLayers.join(', '),
          allowedPlotOffLayers: r.plotOffLayers.filter(name => item.fields[PLOT_PERMISSION + name.toLowerCase()] === 'yes').join(', '),
          uncertainBendObjects: r.uncertainBends.length,
          uncertainBendChoice: r.uncertainChoice ?? (r.uncertainBends.length > 0 ? 'undecided' : ''),
          removedTotal: r.removedTotal,
          batchLayersRemoved: [...r.preview.layers].filter(([key]) => removedLayers.has(key)).map(([, layer]) => layer.name).join(', '),
          ...Object.fromEntries(Object.entries(r.counts).map(([k, v]) => [`removed_${k}`, v])),
          overlaps: r.overlaps,
        };
      },
      // Closes over THIS profile: one Save = one operation object = one set of settings.
      reportMeta: () => ({ profile, removedLayerKeys: [...removedLayers].sort(), layerChoices: Object.fromEntries([...layerChoices].sort(([a], [b]) => a.localeCompare(b))), engraveText }),
      applyToDrawing: {
        label: tr('Apply to Drawing'),
        allowUploadedFiles: true,
        canApply: (item) => {
          const r = item.result?.res;
          if (!r || bendChoicePending(r)) return false;
          const hasOutput = r.kept.length > 0 || r.bendLines.length > 0 || (r.engraveItems?.length ?? 0) > 0;
          if (item.source.kind !== 'custom') return hasOutput;
          if (r.plotOffLayers.length && !hasOutput) return false;
          return (
            r.removedTotal > 0 ||
            Boolean([...(r.bendLines ?? []), ...(r.bendNotes ?? []), ...(r.engraveItems ?? [])].some((b) => b.entity.layer !== b.layer)) ||
            r.joinedSources.length > 0 ||
            r.joinedCreated.length > 0 ||
            Boolean(item.overrides[CORRECT_UNITS] && doc.settings.unsupportedSourceUnits)
          );
        },
        apply: (item) => {
          if (!item.result?.res) return;
          const r = item.result.res;
          const unitCorrection = item.overrides[CORRECT_UNITS] && doc.settings.unsupportedSourceUnits;
          const bridgeOnly = r.joinedCreated.filter((e) => e.type === 'line').length;
          // Apply keeps the drawing's Plot settings. Exporting that whole drawing would
          // lose the per-file permission and could add paths outside the selection.
          const needsScopedCopy = r.plotOffLayers.length > 0 || doc.layers.some(layer => layer.printable === false);
          const cleanedCopy = !needsScopedCopy ? undefined : !canWriteCleaned(r, profile.output) ? null : {
            format: profile.output.format,
            download: () => {
              const file = cleanedDxf(item, r, profile.output);
              onDownload(new Blob([file.bytes], { type: file.mimeType }), file.fileName);
            },
          };
          if (item.source.kind !== 'custom') {
            const srcDoc = parsedCache.current.get(item.id)?.doc;
            if (!srcDoc) return false;
            const effectiveSrc = item.overrides[CORRECT_UNITS] && srcDoc.settings.unsupportedSourceUnits ? withCorrectedUnits(srcDoc) : srcDoc;
            onApplyDoc(
              (d) => appendLaserCleanupToDocument(d, effectiveSrc, r),
              laserCleanApplySummary({
                removed: r.removedTotal,
                joined: r.joinedSources.length,
                bridged: bridgeOnly,
                unitsCorrected: Boolean(item.overrides[CORRECT_UNITS] && srcDoc.settings.unsupportedSourceUnits),
                bends: r.bendLines.length,
                open: r.openContours,
                overlaps: r.overlaps,
                selected: false,
              }),
              { ids: [], openEnds: [], cleanedCopy },
            );
            return;
          }
          // Ids fixed before the apply, so what is left (open contours, double cuts) can be selected after it.
          const plan = planLaserCleanupApply(r);
          const ids = [...new Set([...plan.openIds, ...plan.overlapIds])];
          const next = prepareLaserApply(unitCorrection ? withCorrectedUnits(doc) : doc, r, plan.childIds);
          if (typeof next === 'string') {
            onLog(next);
            return commandHistoryLine(next, lang);
          }
          onApplyDoc(
            () => next,
            laserCleanApplySummary({
              removed: r.removedTotal,
              joined: r.joinedSources.length,
              bridged: bridgeOnly,
              unitsCorrected: Boolean(unitCorrection),
              bends: r.bendLines.length,
              open: r.openContours,
              overlaps: r.overlaps,
              selected: ids.length > 0,
            }),
            { ids, openEnds: r.preview.openEnds, cleanedCopy },
          );
          // The studio closes itself when Apply discards no other batch work.
        },
      },
      settingsPanel: (
        <div className="laser-settings" data-testid="laser-settings">
          <div className="laser-settings-row">
            <label>
              {tr("Profile")}{' '}
              <select data-testid="laser-profile" value={baseProfileId} onChange={(e) => selectProfile(e.target.value)}>
                {allProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.builtIn && LC_STUDIO.profiles[p.id] ? lcText(LC_STUDIO.profiles[p.id], lang) : p.name}
                  </option>
                ))}
              </select>
            </label>
            {modified && <span className="bfs-dim" data-testid="laser-profile-modified">{tr("(modified)")}</span>}
            <input
              type="text"
              placeholder={tr("New profile name…")}
              aria-label={tr("New profile name")}
              data-testid="laser-profile-name"
              value={newProfileName}
              onChange={(e) => setNewProfileName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && saveAsProfile()}
            />
            <button type="button" className="mini-btn" data-testid="laser-profile-save" disabled={!newProfileName.trim()} onClick={saveAsProfile}>
              {tr("Save profile")}
            </button>
            {customProfiles.some((p) => p.id === baseProfileId) && (
              <button type="button" className="mini-btn" onClick={deleteProfile}>
                {tr("Delete profile")}
              </button>
            )}
          </div>
          <div className="laser-rules" role="group" aria-label={tr("Remove")}>
            <span className="laser-rules-title">{tr("Remove:")}</span>
            {LASER_RULES.map((r) => (
              <label key={r.id} title={lcText(r.description, lang)} className="laser-rule">
                <input type="checkbox" data-testid={`laser-rule-${r.id}`} checked={profile.rules[r.id]} onChange={(e) => setRule(r.id, e.target.checked)} />
                {tr(r.label)}
                {r.heuristic && <span className="bfs-dim" title={tr("Geometry heuristic — check the preview")}> ◆</span>}
              </label>
            ))}
          </div>
          <div className="laser-settings-row">
            <label title={tr("Keep cut geometry on these layers. Dashed and centre marks inside blocks still follow the linetype rules unless their own layer is listed. Comma separated, * wildcard.")}>
              {tr("Keep layers")}{' '}
              <LiveLayerField
                data-testid="laser-keep-layers"
                placeholder={tr("e.g. CUT, KONTUR*")}
                value={profile.keepLayers}
                key={`keep-${baseProfileId}`}
                onCommit={(keepLayers) => patchProfile({ keepLayers })}
              />
            </label>
            <label title={tr("Extra layers to remove. Comma separated, * wildcard.")}>
              {tr("Also remove layers")}{' '}
              <LiveLayerField
                data-testid="laser-remove-layers"
                placeholder={tr("e.g. MARK*, ENGRAVE")}
                value={profile.removeLayers}
                key={`remove-${baseProfileId}`}
                onCommit={(removeLayers) => patchProfile({ removeLayers })}
              />
            </label>
            <label title={tr("CAD colour numbers (ACI 1–255) to remove, e.g. 1 = red.")}>
              {tr("Remove colours")}{' '}
              <input
                type="text"
                className="laser-short"
                data-testid="laser-remove-colors"
                placeholder={tr("e.g. 1, 6")}
                defaultValue={profile.removeColors.join(', ')}
                key={`colors-${baseProfileId}`}
                onKeyDown={blurOnEnter}
                onBlur={(e) => {
                  const removeColors = e.target.value
                    .split(/[,\s]+/)
                    .filter(Boolean)
                    .map((s) => Number(s))
                    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 255);
                  e.target.value = removeColors.join(', ');
                  patchProfile({ removeColors });
                }}
              />
            </label>
          </div>
          <div className="laser-settings-row">
            <label title={tr("Frame detection, ¾ thread arcs, centre marks, countersink rings and dashed bend lines are recognised from the geometry (◆). Off = names, types and linetypes only.")}>
              <input type="checkbox" data-testid="laser-geometry" checked={profile.useGeometry} onChange={(e) => patchProfile({ useGeometry: e.target.checked })} /> {tr("Geometry rules ◆")}
            </label>
            <label>
              <input type="checkbox" data-testid="laser-join" checked={profile.joinContours} onChange={(e) => patchProfile({ joinContours: e.target.checked })} /> {tr("Join loose segments into contours")}
            </label>
            <label title={tr("End points closer than this are treated as touching (mm). Kept geometry is never moved more than this.")}>
              {tr("tolerance")}{' '}
              <LaserToleranceInput
                value={profile.joinToleranceMm}
                key={`tol-${baseProfileId}`}
                lang={lang}
                onChange={(joinToleranceMm) => patchProfile({ joinToleranceMm })}
              />
            </label>
            <span className="laser-sep" />
            <label>
              {tr("Output")}{' '}
              <select data-testid="laser-format" value={profile.output.format} onChange={(e) => patchProfile({ output: { ...profile.output, format: e.target.value === 'R2000' ? 'R2000' : 'R12' } })}>
                <option value="R12">{tr("DXF R12 (most compatible)")}</option>
                <option value="R2000">{tr("DXF R2000")}</option>
              </select>
            </label>
            <label>
              {tr("layer")}{' '}
              <input
                type="text"
                className="laser-short"
                data-testid="laser-out-layer"
                defaultValue={profile.output.layerName}
                key={`layer-${baseProfileId}`}
                onKeyDown={blurOnEnter}
                onBlur={(e) => {
                  const layerName = e.target.value.replace(/[<>/\\":;?*|=,`]/g, '_').trim().slice(0, 64) || 'CUT';
                  e.target.value = layerName;
                  patchProfile({ output: { ...profile.output, layerName } });
                }}
              />
            </label>
            <label title={tr("CAD colour number (ACI) of the cut layer (7 = white/black, 1 = red, 3 = green, 5 = blue)")}>
              {tr("colour")}{' '}
              <CommitNumberInput
                className="laser-short"
                min={1}
                max={255}
                data-testid="laser-out-color"
                value={profile.output.colorAci}
                key={`aci-${baseProfileId}`}
                onCommit={(v) => {
                  const aci = v === null ? NaN : Math.round(v);
                  if (aci >= 1 && aci <= 255) patchProfile({ output: { ...profile.output, colorAci: aci } });
                }}
              />
            </label>
          </div>
        </div>
      ),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profileKey, configKey, columns, process, baseProfileId, allProfiles, modified, newProfileName, customProfiles, fit, activeLayer, removedLayers, layerChoices, chooseLayerRole, engraveText, nestSheetsOnly, lang],
  );

  return (
    <>{fillDialog}<BatchFileStudio<LaserItemResult>
      operation={operation}
      sourceNotice={doc.isoLinks?.length ? isoCutNotice(lang) : undefined}
      initialSources={initialSources}
      onClose={onClose}
      onDownload={onDownload}
      onLog={onLog}
      uiLang={lang}
     /></>
  );
}
