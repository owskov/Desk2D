/**
 * LASERCLEAN — "DXF Laser Cleanup" studio: clean one drawing or a batch of 100+ DXF/DWG files so
 * they are ready for laser cutting. Built on the shared BatchFileStudio (src/components/batch/).
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import type { CadDocument } from '@core/index';
import { historyCount, historyLine, historyLineCount, historyPart, renderHistoryText, writtenHistoryLine } from '@core/historyMessage';
import { BatchFileStudio, type BatchColumn, type BatchOperation } from './batch/BatchFileStudio';
import type { BatchItem, BatchSource } from '../libs/batch/batchModel';
import { declaredUnitsReasonText, importUnitsNoteLine, parseExternalCadFileForNesting } from './nestingFileLoader';
import {
  BUILTIN_LASER_PROFILES,
  LASER_RULES,
  applyLaserCleanupToDocument,
  cleanDocumentForLaser,
  collectLaserSourceLayers,
  cloneLaserProfile,
  laserWritable,
  getDefaultLaserProfile,
  sanitizeLaserProfile,
  laserCountsText,
  writeLaserDxf,
  type LaserCategory,
  type LaserCleanupProfile,
  type LaserCleanupResult,
  type LaserRuleId,
} from '../libs/laser/laserCleanup';
import { useUiI18n } from './UiLanguageContext';

const PROFILE_STORE_KEY = 'desk2d.laserCleanup.profiles.v1';
const ACTIVE_PROFILE_KEY = 'desk2d.laserCleanup.activeProfile.v1';

interface LaserItemResult {
  res?: LaserCleanupResult;
  sourceLayers: ReadonlyMap<string, { name: string }>;
}

interface DrawingSourceData {
  doc: CadDocument;
  scopeIds: string[] | null;
}

export interface LaserCleanupDialogProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  onApplyDoc: (updater: (d: CadDocument) => CadDocument, logMsg: string) => void;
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

const CAT_COLORS: Record<LaserCategory | 'keep', string> = {
  keep: 'var(--text-main)',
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
const LaserPreviewSvg = React.memo(function LaserPreviewSvg({
  result,
  side,
  fit,
  thumb = false,
  activeLayer,
}: {
  result: LaserCleanupResult;
  side: 'before' | 'after';
  fit: PreviewFit;
  thumb?: boolean;
  activeLayer?: string | null;
}) {
  const { tr } = useUiI18n();
  // Both sides always share one view box so side-by-side and the slider stay aligned.
  const layer = activeLayer == null ? undefined : result.preview.layers.get(activeLayer);
  const bb = (fit === 'part' ? result.preview.cutBBox : null) ?? result.preview.bbox;
  if (!bb) return <div className="bfs-preview-empty bfs-dim">{tr("Nothing to draw.")}</div>;
  const w = Math.max(bb.maxX - bb.minX, 1e-6);
  const h = Math.max(bb.maxY - bb.minY, 1e-6);
  const pad = Math.max(w, h) * 0.04;
  const viewBox = `${bb.minX - pad} ${-(bb.maxY + pad)} ${w + pad * 2} ${h + pad * 2}`;
  const paths = side === 'before' ? result.preview.before : result.preview.after;
  const dotR = Math.max(w, h) * 0.008;
  return (
    <svg viewBox={viewBox} preserveAspectRatio="xMidYMid meet" role="img" aria-label={side === 'before' ? 'Original drawing' : 'Cleaned cut geometry'} data-paths={paths.length}>
      <g transform="scale(1,-1)" fill="none" strokeLinejoin="round" strokeLinecap="round">
        {paths.map((p, i) => (
          <path
            key={`${p.cat}-${i}`}
            d={p.d}
            data-cat={p.cat}
            stroke={CAT_COLORS[p.cat]}
            strokeWidth={p.cat === 'keep' ? 1.4 : 1}
            strokeOpacity={side === 'before' && layer?.path ? 0.22 : p.cat === 'keep' || side === 'after' ? 1 : 0.75}
            strokeDasharray={side === 'before' && p.cat !== 'keep' ? '4 3' : undefined}
            vectorEffect="non-scaling-stroke"
          />
        ))}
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
      <summary>{tr("Batch layers (")}{layers.length}){removedLayers.size > 0 && ` · ${renderHistoryText(historyCount(removedLayers.size, '1 set to remove', '{count} set to remove'), lang)}`}</summary>
      <p className="bfs-dim">{tr("Select a layer to highlight matching files and its geometry in Before. Remove affects every matching file in this batch.")}</p>
      {(layers.length > 0 || activeLayer !== null || removedLayers.size > 0) && (
        <div className="laser-layer-tools">
          <input type="search" className="bfs-search" aria-label={tr("Search batch layers")} placeholder={tr("Search layers…")} value={query} onChange={(event) => setQuery(event.target.value)} />
          {activeLayer !== null && <button type="button" className="mini-btn" onClick={() => selectLayer(null)}>{tr("Clear highlight")}</button>}
          {removedLayers.size > 0 && <button type="button" className="mini-btn" onClick={resetRemovals}>{tr("Reset removals")}</button>}
        </div>
      )}
      <ul className="laser-layer-list">
        {layers.filter(([key]) => key.includes(query.trim().toLowerCase())).map(([key, { name, count }]) => (
          <li key={key}>
            <button type="button" className={`mini-btn ${activeLayer === key ? 'accent' : ''}`} aria-pressed={activeLayer === key}
              onClick={() => selectLayer(activeLayer === key ? null : key)} title={name}>
              <span>{name}</span> <small>{renderHistoryText(historyCount(count, '1 file', '{count} files'), lang)}</small>
            </button>
            <label>
              <input type="checkbox" checked={removedLayers.has(key)} aria-label={renderHistoryText(historyPart('Remove layer {name} from the batch', { name }), lang)} onChange={() => toggleLayer(key)} />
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
  header: 'Open',
  title: 'Open contours in the result (should be 0)',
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

function otherCount(r: LaserCleanupResult): number {
  return OTHER_CATS.reduce((s, c) => s + r.counts[c], 0);
}

const CORRECT_UNITS = 'correct-source-units-mm';

function withCorrectedUnits(doc: CadDocument): CadDocument {
  const { unsupportedSourceUnits: _reason, unsupportedSourceUnitsCode: _code, importUnitsNote: _note, ...settings } = doc.settings;
  return { ...doc, settings: { ...settings, units: 'mm' } };
}

export function LaserCleanupDialog(props: LaserCleanupDialogProps): React.ReactElement {
  const { tr, lang } = useUiI18n();
  const say = (text: Parameters<typeof renderHistoryText>[0]) => renderHistoryText(text, lang);
  const { doc, selectedIds, onApplyDoc, onDownload, onLog, onClose } = props;
  const [customProfiles, setCustomProfiles] = useState<LaserCleanupProfile[]>(loadCustomProfiles);
  const [profile, setProfile] = useState<LaserCleanupProfile>(() => loadInitialProfile(customProfiles));
  const [baseProfileId, setBaseProfileId] = useState(profile.id);
  const [newProfileName, setNewProfileName] = useState('');
  // Parsed source documents per item. Errors are never cached, so "Retry failed files" re-reads.
  const parsedCache = useRef(new Map<string, { doc: CadDocument; warnings: string[] }>());
  const [fit, setFit] = useState<PreviewFit>('sheet');
  const [activeLayer, setActiveLayer] = useState<string | null>(null);
  const [removedLayers, setRemovedLayers] = useState<ReadonlySet<string>>(() => new Set());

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
    onLog(historyLine('LASERCLEAN: Saved profile "{name}".', { name }));
  };

  const deleteProfile = () => {
    const target = customProfiles.find((p) => p.id === baseProfileId);
    if (!target) return;
    const next = customProfiles.filter((p) => p.id !== target.id);
    setCustomProfiles(next);
    saveCustomProfiles(next);
    selectProfile(BUILTIN_LASER_PROFILES[0].id);
    onLog(historyLine('LASERCLEAN: Deleted profile "{name}".', { name: target.name }));
  };

  // ---- initial source: the open drawing (or the selection when noun-first) ----
  const initialSources = useMemo<BatchSource[]>(() => {
    if (doc.entities.length === 0) return [];
    const scope = selectedIds.size > 0 ? [...selectedIds].filter((id) => doc.entities.some((e) => e.id === id)) : null;
    const label = scope && scope.length > 0 ? `Selection (${scope.length}) — ${doc.name}` : `Current drawing — ${doc.name}`;
    return [{ kind: 'custom', label, data: { doc, scopeIds: scope && scope.length > 0 ? scope : null } satisfies DrawingSourceData }];
    // The studio snapshots the drawing when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const profileRef = useRef(profile);
  profileRef.current = profile;
  const removedLayersRef = useRef(removedLayers);
  removedLayersRef.current = removedLayers;

  const process = useCallback(async (item: BatchItem<LaserItemResult>) => {
    let parsed: { doc: CadDocument; warnings: string[] } | { error: string } | undefined = parsedCache.current.get(item.id);
    if (!parsed) {
      if (item.source.kind === 'custom') {
        const data = item.source.data as DrawingSourceData;
        const { importUnitsNote, unsupportedSourceUnits } = data.doc.settings;
        parsed = { doc: data.doc, warnings: importUnitsNote && !unsupportedSourceUnits ? [importUnitsNoteLine(importUnitsNote)] : [] };
      } else {
        const file = item.source.file as File;
        const res = await parseExternalCadFileForNesting(file, 'mm', { keepUnsupportedUnitDeclaration: true });
        parsed = !res.ok
          ? { error: res.error }
          : res.doc.entities.length === 0
            ? { error: historyLine('no drawable objects found — is this a valid ASCII/binary DXF or DWG? Re-export it from your CAD program, or remove it from the list.') }
            : { doc: res.doc, warnings: [...res.warnings, ...(res.unitAssumed ? [historyLine('No units in file — assumed millimetres.')] : [])] };
      }
      if (!('error' in parsed)) parsedCache.current.set(item.id, parsed);
    }
    if ('error' in parsed) return { error: historyLine('Could not read file: {error}', { error: declaredUnitsReasonText(parsed.error) }) };
    const badUnits = parsed.doc.settings.unsupportedSourceUnits;
    const correctUnits = Boolean(badUnits && item.overrides[CORRECT_UNITS]);
    const scopeIds = item.source.kind === 'custom' ? (item.source.data as DrawingSourceData).scopeIds : null;
    const scope = scopeIds ? new Set(scopeIds) : null;
    if (badUnits && !correctUnits) {
      return {
        result: { sourceLayers: collectLaserSourceLayers(parsed.doc, scope) } satisfies LaserItemResult,
        error: historyLine('{reason} If the coordinates are already in millimetres, enable “Correct source units to mm” under Exceptions.', { reason: declaredUnitsReasonText(badUnits) }),
      };
    }
    const res = cleanDocumentForLaser(correctUnits ? withCorrectedUnits(parsed.doc) : parsed.doc, profileRef.current, {
      overrides: item.overrides,
      scopeIds: scope,
      removedLayerKeys: removedLayersRef.current,
    });
    const warnings = [...parsed.warnings];
    if (badUnits) warnings.push(historyLine('Unit declaration corrected to millimetres for this file. Coordinates were used at their original values.'));
    return { result: { res, sourceLayers: res.preview.layers }, warnings: [...warnings, ...res.warnings] };
  }, []);

  const num = (fn: (r: LaserCleanupResult) => number) => (it: BatchItem<LaserItemResult>) => (it.result?.res ? fn(it.result.res) : null);
  const columns = useMemo<BatchColumn<LaserItemResult>[]>(() => {
    const c = (id: string, header: string, title: string, fn: (r: LaserCleanupResult) => number): BatchColumn<LaserItemResult> => ({
      id,
      header,
      title,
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
        header: 'After',
        title: 'Cleaned result (zoomed to the part)',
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
      OPEN_COLUMN,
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
  }, []);

  // Output layer/colour only affect writing, not the cleanup → no re-processing of 100 files.
  const profileKey = JSON.stringify(profile);
  // Only what changes the cleanup result: saving the same settings as a named profile (new id/name,
  // builtIn false) must not re-process the batch and wipe the review marks.
  const configKey = JSON.stringify({ ...profile, id: '', name: '', builtIn: false, output: { format: profile.output.format }, removedLayers: [...removedLayers].sort() });

  const operation = useMemo<BatchOperation<LaserItemResult>>(
    () => ({
      id: 'laser-clean',
      title: 'DXF Laser Cleanup',
      emptyHint: (
        <>
          {tr("One drawing with many parts? Split it first with")} <b>{tr("Split Parts")}</b> {tr("(SPLITPARTS), save the parts as DXF files and drop them here.")}
        </>
      ),
      accept: '.dxf,.dwg',
      acceptLabel: '.DXF/.DWG',
      outputExt: '.dxf',
      defaultSuffix: '_laser',
      downloadOnly: true,
      configKey,
      // Layer name / colour only change the written file: no re-processing, but earlier saves are outdated.
      outputKey: JSON.stringify(profile.output),
      rules: [
        ...LASER_RULES.map((r) => ({ id: r.id, label: r.label, description: r.description, defaultOn: profile.rules[r.id] })),
        {
          id: CORRECT_UNITS,
          label: historyLine('Correct source units to mm'),
          description: 'For a wrong, unsupported declaration only. Verify the coordinates already represent millimetres. This does not convert geometry.',
          defaultOn: false,
          visibleFor: (item) => Boolean(parsedCache.current.get(item.id)?.doc.settings.unsupportedSourceUnits),
        },
      ],
      process,
      columns,
      itemVerb: 'cleaned',
      // Only when the chosen DXF version can hold at least one kept object.
      canSave: (item) => Boolean(item.result?.res?.kept.some((e) => laserWritable(e, profile.output.format))),
      onRemoveItems: (ids) => {
        for (const id of ids) parsedCache.current.delete(id);
      },
      renderListTools: (items) => <BatchLayers items={items} activeLayer={activeLayer} removedLayers={removedLayers}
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
        }} />,
      isRowHighlighted: (item) => activeLayer !== null && Boolean(item.result?.sourceLayers.has(activeLayer)),
      renderPreview: (item, side) => (item.result?.res ? <LaserPreviewSvg result={item.result.res} side={side} fit={fit} activeLayer={activeLayer} /> : null),
      renderDetails: (item) => {
        if (!item.result?.res) return null;
        const r = item.result.res;
        const selectedLayer = activeLayer === null ? undefined : r.preview.layers.get(activeLayer);
        return (
          <div className="laser-details" data-testid="laser-details">
            {activeLayer !== null && <div role="status">{selectedLayer
              ? say(historyPart(selectedLayer.path ? 'Layer {name} highlighted in Before' : 'Layer {name} has no previewable geometry', { name: selectedLayer.name }))
              : tr('This file does not use the selected layer.')}</div>}
            <div>
              {/* UT R3: real singular and plural in the UI language (was "cut object(s):"). */}
              <b>{say(historyCount(r.kept.length, '1 cut object:', '{count} cut objects:'))}</b>{' '}
              {say(historyCount(r.closedContours, '1 closed contour', '{count} closed contours'))}
              {r.openContours > 0 ? <span className="bfs-err-text">, {say(historyCount(r.openContours, '1 open contour', '{count} open contours'))}</span> : ''}
              {r.joinedSegments > 0 ? ` · ${say(historyCount(r.joinedSegments, '1 segment joined', '{count} segments joined'))}` : ''}
              {' · '}{say(historyPart('removed {count}: {summary}', { count: r.removedTotal, summary: laserCountsText(r.counts) }))}
            </div>
            {r.notes.length > 0 && (
              <ul className="laser-notes" data-testid="laser-notes">
                {r.notes.map((n, i) => (
                  <li key={i}>ℹ {writtenHistoryLine(n, lang) ?? n}</li>
                ))}
              </ul>
            )}
            <div className="laser-legend" aria-label={tr("Legend")}>
              <span className="bfs-seg" role="group" aria-label={tr("Preview zoom")}>
                <button type="button" className={`bfs-seg-btn ${fit === 'sheet' ? 'active' : ''}`} aria-pressed={fit === 'sheet'} data-testid="laser-fit-sheet" onClick={() => setFit('sheet')}>
                  {tr("Fit sheet")}
                </button>
                <button type="button" className={`bfs-seg-btn ${fit === 'part' ? 'active' : ''}`} aria-pressed={fit === 'part'} data-testid="laser-fit-part" onClick={() => setFit('part')}>
                  {tr("Fit part")}
                </button>
              </span>
              {(['keep', ...LASER_RULES.map((x) => x.id), 'custom', 'unsupported'] as Array<LaserCategory | 'keep'>)
                .filter((cat) => cat === 'keep' || r.counts[cat as LaserCategory] > 0)
                .map((cat) => (
                  <span key={cat} className="laser-legend-item">
                    <span className="laser-swatch" style={{ background: CAT_COLORS[cat] }} />
                    {cat === 'keep'
                      ? say(historyPart('cut'))
                      : cat === 'custom'
                        ? say(historyPart('your layer/colour rules'))
                        : cat === 'unsupported'
                          ? say(historyPart('unsupported'))
                          : tr(LASER_RULES.find((x) => x.id === cat)?.label ?? '')}
                  </span>
                ))}
            </div>
          </div>
        );
      },
      buildOutput: (item) => {
        if (!item.result?.res) return null;
        if (item.result.res.kept.length === 0) return null;
        const { text } = writeLaserDxf(item.result.res, profile.output, item.fileName.replace(/\.[^.]+$/, ''));
        return { fileName: item.fileName, bytes: new TextEncoder().encode(text), mimeType: 'application/dxf' };
      },
      reportFields: (item) => {
        if (!item.result?.res) return {};
        const r = item.result.res;
        return {
          cutObjects: r.kept.length,
          closedContours: r.closedContours,
          openContours: r.openContours,
          removedTotal: r.removedTotal,
          batchLayersRemoved: [...r.preview.layers].filter(([key]) => removedLayers.has(key)).map(([, layer]) => layer.name).join(', '),
          ...Object.fromEntries(Object.entries(r.counts).map(([k, v]) => [`removed_${k}`, v])),
          overlaps: r.overlaps,
        };
      },
      // Closes over THIS profile: one Save = one operation object = one set of settings.
      reportMeta: () => ({ profile, removedLayerKeys: [...removedLayers].sort() }),
      applyToDrawing: {
        label: tr('Apply to Drawing'),
        canApply: (item) =>
          item.source.kind === 'custom' && Boolean(item.result?.res) && ((item.result?.res?.removedTotal ?? 0) > 0 ||
            (item.result?.res?.joinedSources.length ?? 0) > 0 ||
            (item.result?.res?.joinedCreated.length ?? 0) > 0 ||
            Boolean(item.overrides[CORRECT_UNITS] && doc.settings.unsupportedSourceUnits)),
        apply: (item) => {
          if (!item.result?.res) return;
          const r = item.result.res;
          const unitCorrection = item.overrides[CORRECT_UNITS] && doc.settings.unsupportedSourceUnits;
          const bridgeOnly = r.joinedCreated.filter((e) => e.type === 'line').length;
          const joined =
            r.joinedSources.length > 0
              ? historyCount(r.joinedSources.length, ', joined 1 segment into contours', ', joined {count} segments into contours')
              : bridgeOnly > 0
                ? historyCount(bridgeOnly, ', closed 1 gap with a bridge line', ', closed {count} gaps with bridge lines')
                : '';
          onApplyDoc(
            (d) => applyLaserCleanupToDocument(unitCorrection && d.settings.unsupportedSourceUnits ? withCorrectedUnits(d) : d, r),
            historyLineCount(r.removedTotal, 'LASERCLEAN: Removed 1 object{joined}.{units} Undo with Ctrl+Z.',
              'LASERCLEAN: Removed {count} objects{joined}.{units} Undo with Ctrl+Z.', {
                joined, units: unitCorrection ? historyPart(' Corrected the source unit declaration to mm.') : '',
              }),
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
                    {p.name}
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
              <label key={r.id} title={r.description} className="laser-rule">
                <input type="checkbox" data-testid={`laser-rule-${r.id}`} checked={profile.rules[r.id]} onChange={(e) => setRule(r.id, e.target.checked)} />
                {tr(r.label)}
                {r.heuristic && <span className="bfs-dim" title={tr("Geometry heuristic — check the preview")}> ◆</span>}
              </label>
            ))}
          </div>
          <div className="laser-settings-row">
            <label title={tr("Keep cut geometry on these layers. Dashed and centre marks inside blocks still follow the linetype rules unless their own layer is listed. Comma separated, * wildcard.")}>
              {tr("Keep layers")}{' '}
              <input
                type="text"
                data-testid="laser-keep-layers"
                placeholder={tr("e.g. CUT, KONTUR*")}
                defaultValue={profile.keepLayers}
                key={`keep-${baseProfileId}`}
                onKeyDown={blurOnEnter}
                onBlur={(e) => e.target.value !== profile.keepLayers && patchProfile({ keepLayers: e.target.value })}
              />
            </label>
            <label title={tr("Extra layers to remove. Comma separated, * wildcard.")}>
              {tr("Also remove layers")}{' '}
              <input
                type="text"
                data-testid="laser-remove-layers"
                placeholder={tr("e.g. MARK*, ENGRAVE")}
                defaultValue={profile.removeLayers}
                key={`remove-${baseProfileId}`}
                onKeyDown={blurOnEnter}
                onBlur={(e) => e.target.value !== profile.removeLayers && patchProfile({ removeLayers: e.target.value })}
              />
            </label>
            <label title={tr("CAD colour numbers (ACI 1–255) to remove, e.g. 1 = red.")}>
              {tr("Remove colours")}{' '}
              <input
                type="text"
                className="laser-short"
                data-testid="laser-remove-colors"
                placeholder="e.g. 1, 6"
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
              <input
                type="number"
                className="laser-short"
                min={0}
                max={1}
                step={0.001}
                defaultValue={profile.joinToleranceMm}
                key={`tol-${baseProfileId}`}
                onKeyDown={blurOnEnter}
                onBlur={(e) => {
                  const v = Number(e.target.value);
                  if (e.target.value.trim() !== '' && Number.isFinite(v) && v >= 0 && v <= 1) patchProfile({ joinToleranceMm: v });
                  else e.target.value = String(profile.joinToleranceMm);
                }}
              />{' '}
              mm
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
              <input
                type="number"
                className="laser-short"
                min={1}
                max={255}
                data-testid="laser-out-color"
                defaultValue={profile.output.colorAci}
                key={`aci-${baseProfileId}`}
                onKeyDown={blurOnEnter}
                onBlur={(e) => {
                  const v = Math.round(Number(e.target.value));
                  if (v >= 1 && v <= 255) patchProfile({ output: { ...profile.output, colorAci: v } });
                  else e.target.value = String(profile.output.colorAci);
                }}
              />
            </label>
          </div>
        </div>
      ),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profileKey, configKey, columns, process, baseProfileId, allProfiles, modified, newProfileName, customProfiles, fit, activeLayer, removedLayers],
  );

  return (
    <BatchFileStudio<LaserItemResult>
      operation={operation}
      initialSources={initialSources}
      onClose={onClose}
      onDownload={onDownload}
      onLog={onLog}
    />
  );
}
