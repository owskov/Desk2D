/**
 * LASERCLEAN — "DXF Laser Cleanup" studio: clean one drawing or a batch of 100+ DXF/DWG files so
 * they are ready for laser cutting. Built on the shared BatchFileStudio (src/components/batch/).
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import type { CadDocument } from '@core/index';
import { BatchFileStudio, type BatchColumn, type BatchOperation } from './batch/BatchFileStudio';
import type { BatchItem, BatchSource } from '../libs/batch/batchModel';
import { parseExternalCadFileForNesting } from './nestingFileLoader';
import {
  BUILTIN_LASER_PROFILES,
  LASER_RULES,
  applyLaserCleanupToDocument,
  cleanDocumentForLaser,
  cloneLaserProfile,
  getDefaultLaserProfile,
  sanitizeLaserProfile,
  summarizeLaserCounts,
  writeLaserDxf,
  type LaserCategory,
  type LaserCleanupProfile,
  type LaserCleanupResult,
  type LaserRuleId,
} from '../libs/laser/laserCleanup';

const PROFILE_STORE_KEY = 'desk2d.laserCleanup.profiles.v1';
const ACTIVE_PROFILE_KEY = 'desk2d.laserCleanup.activeProfile.v1';

interface LaserItemResult {
  res: LaserCleanupResult;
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

function LaserPreviewSvg({ result, side }: { result: LaserCleanupResult; side: 'before' | 'after' }) {
  const bb = result.preview.bbox;
  if (!bb) return <div className="bfs-preview-empty bfs-dim">Nothing to draw.</div>;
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
            strokeOpacity={p.cat === 'keep' || side === 'after' ? 1 : 0.75}
            strokeDasharray={side === 'before' && p.cat !== 'keep' ? '4 3' : undefined}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {side === 'after' &&
          result.preview.openEnds.map((pt, i) => (
            <circle key={i} cx={pt.x} cy={pt.y} r={dotR} fill="#ef4444" data-testid="laser-open-end" />
          ))}
      </g>
    </svg>
  );
}

function otherCount(r: LaserCleanupResult): number {
  return OTHER_CATS.reduce((s, c) => s + r.counts[c], 0);
}

export function LaserCleanupDialog(props: LaserCleanupDialogProps): React.ReactElement {
  const { doc, selectedIds, onApplyDoc, onDownload, onLog, onClose } = props;
  const [customProfiles, setCustomProfiles] = useState<LaserCleanupProfile[]>(loadCustomProfiles);
  const [profile, setProfile] = useState<LaserCleanupProfile>(() => loadInitialProfile(customProfiles));
  const [baseProfileId, setBaseProfileId] = useState(profile.id);
  const [newProfileName, setNewProfileName] = useState('');
  const parsedCache = useRef(new Map<string, { doc: CadDocument; warnings: string[] } | { error: string }>());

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

  const process = useCallback(async (item: BatchItem<LaserItemResult>) => {
    let parsed = parsedCache.current.get(item.id);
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
            ? { error: 'no drawable objects found — is this a valid ASCII/binary DXF or DWG? Re-export it from your CAD program, or remove it from the list.' }
            : { doc: res.doc, warnings: [...res.warnings, ...(res.unitAssumed ? ['No units in file — assumed millimetres.'] : [])] };
      }
      parsedCache.current.set(item.id, parsed);
    }
    if ('error' in parsed) return { error: `Could not read file: ${parsed.error}` };
    const scopeIds = item.source.kind === 'custom' ? (item.source.data as DrawingSourceData).scopeIds : null;
    const res = cleanDocumentForLaser(parsed.doc, profileRef.current, {
      overrides: item.overrides,
      scopeIds: scopeIds ? new Set(scopeIds) : null,
    });
    return { result: { res }, warnings: [...parsed.warnings, ...res.warnings] };
  }, []);

  const num = (fn: (r: LaserCleanupResult) => number) => (it: BatchItem<LaserItemResult>) => (it.result ? fn(it.result.res) : null);
  const columns = useMemo<BatchColumn<LaserItemResult>[]>(() => {
    const c = (id: string, header: string, title: string, fn: (r: LaserCleanupResult) => number): BatchColumn<LaserItemResult> => ({
      id,
      header,
      title,
      align: 'right',
      value: num(fn),
      render: (it) => {
        const v = it.result ? fn(it.result.res) : null;
        return v === null ? '' : v === 0 ? <span className="bfs-dim">0</span> : v;
      },
    });
    return [
      c('kept', 'Cut', 'Cut objects kept (after joining)', (r) => r.kept.length),
      c('removed', 'Removed', 'Total objects removed', (r) => r.removedTotal),
      c('titleblock', 'Title', 'Title block & frame', (r) => r.counts.titleblock),
      c('text', 'Text', 'Texts & attributes', (r) => r.counts.text),
      c('dimension', 'Dim', 'Dimensions & leaders', (r) => r.counts.dimension),
      c('bend', 'Bend', 'Bend lines', (r) => r.counts.bend),
      c('countersink', 'CSK', 'Countersink symbols', (r) => r.counts.countersink),
      c('thread', 'Thread', 'Thread markings', (r) => r.counts.thread),
      c('centerline', 'CL', 'Centre lines & marks', (r) => r.counts.centerline),
      c('hatch', 'Hatch', 'Hatches, fills & images', (r) => r.counts.hatch),
      c('other', 'Other', 'Construction, duplicates, debris, custom rules, unsupported', otherCount),
      {
        id: 'open',
        header: 'Open',
        title: 'Open contours in the result (should be 0)',
        align: 'right',
        value: num((r) => r.openContours),
        render: (it) => {
          if (!it.result) return '';
          const v = it.result.res.openContours;
          return v > 0 ? <span className="bfs-err-text">{v}</span> : <span className="bfs-dim">0</span>;
        },
      },
    ];
  }, []);

  const configKey = JSON.stringify(profile);

  const operation = useMemo<BatchOperation<LaserItemResult>>(
    () => ({
      id: 'laser-clean',
      title: 'DXF Laser Cleanup',
      accept: '.dxf,.dwg',
      acceptLabel: '.DXF/.DWG',
      outputExt: '.dxf',
      defaultSuffix: '_laser',
      configKey,
      rules: LASER_RULES.map((r) => ({ id: r.id, label: r.label, description: `${r.labelDa} — ${r.description}`, defaultOn: profile.rules[r.id] })),
      process,
      columns,
      renderPreview: (item, side) => (item.result ? <LaserPreviewSvg result={item.result.res} side={side} /> : null),
      renderDetails: (item) => {
        if (!item.result) return null;
        const r = item.result.res;
        return (
          <div className="laser-details" data-testid="laser-details">
            <div>
              <b>{r.kept.length}</b> cut object(s): {r.closedContours} closed{r.openContours > 0 ? <span className="bfs-err-text">, {r.openContours} open</span> : ''}
              {r.joinedSegments > 0 ? ` · ${r.joinedSegments} segments joined` : ''} · removed {r.removedTotal}: {summarizeLaserCounts(r.counts)}
            </div>
            <div className="laser-legend" aria-label="Legend">
              {(['keep', ...LASER_RULES.map((x) => x.id)] as Array<LaserCategory | 'keep'>)
                .filter((cat) => cat === 'keep' || r.counts[cat as LaserCategory] > 0)
                .map((cat) => (
                  <span key={cat} className="laser-legend-item">
                    <span className="laser-swatch" style={{ background: CAT_COLORS[cat] }} />
                    {cat === 'keep' ? 'cut' : LASER_RULES.find((x) => x.id === cat)?.label}
                  </span>
                ))}
            </div>
          </div>
        );
      },
      buildOutput: (item) => {
        if (!item.result) return null;
        if (item.result.res.kept.length === 0) return null;
        const { text } = writeLaserDxf(item.result.res, profile.output, item.fileName.replace(/\.[^.]+$/, ''));
        return { fileName: item.fileName, bytes: new TextEncoder().encode(text), mimeType: 'application/dxf' };
      },
      reportFields: (item) => {
        if (!item.result) return {};
        const r = item.result.res;
        return {
          cutObjects: r.kept.length,
          closedContours: r.closedContours,
          openContours: r.openContours,
          removedTotal: r.removedTotal,
          ...Object.fromEntries(Object.entries(r.counts).map(([k, v]) => [`removed_${k}`, v])),
          overlaps: r.overlaps,
        };
      },
      reportMeta: () => ({ profile }),
      applyToDrawing: {
        label: 'Apply to Drawing',
        canApply: (item) => item.source.kind === 'custom' && Boolean(item.result) && (item.result?.res.removedTotal ?? 0) > 0,
        apply: (item) => {
          if (!item.result) return;
          const r = item.result.res;
          onApplyDoc(
            (d) => applyLaserCleanupToDocument(d, r),
            `LASERCLEAN: Removed ${r.removedTotal} object(s) (${summarizeLaserCounts(r.counts)}). Undo with Ctrl+Z.`,
          );
          onClose();
        },
      },
      settingsPanel: (
        <div className="laser-settings" data-testid="laser-settings">
          <div className="laser-settings-row">
            <label>
              Profile{' '}
              <select data-testid="laser-profile" value={baseProfileId} onChange={(e) => selectProfile(e.target.value)}>
                {allProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {modified && <span className="bfs-dim" data-testid="laser-profile-modified">(modified)</span>}
            <input
              type="text"
              placeholder="New profile name…"
              aria-label="New profile name"
              data-testid="laser-profile-name"
              value={newProfileName}
              onChange={(e) => setNewProfileName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && saveAsProfile()}
            />
            <button type="button" className="mini-btn" data-testid="laser-profile-save" disabled={!newProfileName.trim()} onClick={saveAsProfile}>
              Save profile
            </button>
            {customProfiles.some((p) => p.id === baseProfileId) && (
              <button type="button" className="mini-btn" onClick={deleteProfile}>
                Delete profile
              </button>
            )}
          </div>
          <div className="laser-rules" role="group" aria-label="Remove">
            <span className="laser-rules-title">Remove:</span>
            {LASER_RULES.map((r) => (
              <label key={r.id} title={`${r.labelDa} — ${r.description}`} className="laser-rule">
                <input type="checkbox" data-testid={`laser-rule-${r.id}`} checked={profile.rules[r.id]} onChange={(e) => setRule(r.id, e.target.checked)} />
                {r.label}
                {r.heuristic && <span className="bfs-dim" title="Geometry heuristic — check the preview"> ◆</span>}
              </label>
            ))}
          </div>
          <div className="laser-settings-row">
            <label title="Layers that hold cut geometry — never removed by name, linetype, colour or geometry rules. Comma separated, * wildcard.">
              Keep layers{' '}
              <input type="text" data-testid="laser-keep-layers" placeholder="e.g. CUT, KONTUR*" value={profile.keepLayers} onChange={(e) => patchProfile({ keepLayers: e.target.value })} />
            </label>
            <label title="Extra layers to remove. Comma separated, * wildcard.">
              Also remove layers{' '}
              <input type="text" data-testid="laser-remove-layers" placeholder="e.g. MARK*, ENGRAVE" value={profile.removeLayers} onChange={(e) => patchProfile({ removeLayers: e.target.value })} />
            </label>
            <label title="AutoCAD colour numbers (ACI 1–255) to remove, e.g. 1 = red.">
              Remove colours{' '}
              <input
                type="text"
                className="laser-short"
                data-testid="laser-remove-colors"
                placeholder="e.g. 1, 6"
                defaultValue={profile.removeColors.join(', ')}
                key={`colors-${baseProfileId}`}
                onBlur={(e) =>
                  patchProfile({
                    removeColors: e.target.value
                      .split(/[,\s]+/)
                      .map((s) => Number(s))
                      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 255),
                  })
                }
              />
            </label>
          </div>
          <div className="laser-settings-row">
            <label>
              <input type="checkbox" data-testid="laser-join" checked={profile.joinContours} onChange={(e) => patchProfile({ joinContours: e.target.checked })} /> Join loose segments
              into contours
            </label>
            <label title="End points closer than this are treated as touching (mm). Kept geometry is never moved more than this.">
              tolerance{' '}
              <input
                type="number"
                className="laser-short"
                min={0}
                max={1}
                step={0.001}
                defaultValue={profile.joinToleranceMm}
                key={`tol-${baseProfileId}`}
                onBlur={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0 && v <= 1) patchProfile({ joinToleranceMm: v });
                }}
              />{' '}
              mm
            </label>
            <span className="laser-sep" />
            <label>
              Output{' '}
              <select data-testid="laser-format" value={profile.output.format} onChange={(e) => patchProfile({ output: { ...profile.output, format: e.target.value === 'R2000' ? 'R2000' : 'R12' } })}>
                <option value="R12">DXF R12 (most compatible)</option>
                <option value="R2000">DXF R2000</option>
              </select>
            </label>
            <label>
              layer{' '}
              <input
                type="text"
                className="laser-short"
                data-testid="laser-out-layer"
                defaultValue={profile.output.layerName}
                key={`layer-${baseProfileId}`}
                onBlur={(e) => patchProfile({ output: { ...profile.output, layerName: e.target.value.trim() || 'CUT' } })}
              />
            </label>
            <label title="AutoCAD colour number of the cut layer (7 = white/black, 1 = red, 3 = green, 5 = blue)">
              colour{' '}
              <input
                type="number"
                className="laser-short"
                min={1}
                max={255}
                data-testid="laser-out-color"
                defaultValue={profile.output.colorAci}
                key={`aci-${baseProfileId}`}
                onBlur={(e) => {
                  const v = Math.round(Number(e.target.value));
                  if (v >= 1 && v <= 255) patchProfile({ output: { ...profile.output, colorAci: v } });
                }}
              />
            </label>
          </div>
        </div>
      ),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [configKey, columns, process, baseProfileId, allProfiles, modified, newProfileName, customProfiles],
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
