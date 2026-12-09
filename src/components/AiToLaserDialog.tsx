/**
 * AILASER — "AI → Laser Studio": transform complex Adobe Illustrator (.ai), SVG, PDF, or
 * active Desk2D drawings into 100% laser-cut-ready multi-layer DXF/SVG files (CUT / SCORE /
 * ENGRAVE) without losing detail. Built on the shared BatchFileStudio (single file or batch).
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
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

const ROLE_COLORS: Record<AiLaserRole, string> = {
  cut: '#ef4444',
  score: '#38bdf8',
  engrave: '#4ade80',
  ignore: '#64748b',
};

type PreviewFit = 'full' | 'cut';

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
}: {
  result: AiLaserResult;
  side: 'before' | 'after';
  fit: PreviewFit;
  viewport?: BatchPreviewViewport;
  thumb?: boolean;
  da: boolean;
}) {
  const bb = (fit === 'cut' ? result.preview.cutBBox : null) ?? result.preview.bbox;
  const paths = side === 'before' ? result.preview.before : result.preview.after;
  const pathNodes = useMemo(
    () =>
      paths.map((p, i) => {
        const isIslandTag = p.tag === 'island';
        const stroke = isIslandTag ? '#c084fc' : ROLE_COLORS[p.role];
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

  return (
    <svg viewBox={viewBox} preserveAspectRatio="xMidYMid meet" role="img" aria-label={label} data-paths={paths.length}>
      <g transform="scale(1,-1)" fill="none" strokeLinejoin="round" strokeLinecap="round">
        {pathNodes}
        {!thumb &&
          side === 'before' &&
          result.preview.beforeOpenEnds.slice(0, 120).map((pt, i) => (
            <circle key={`bo-${i}`} cx={pt.x} cy={pt.y} r={dotR * 0.85} fill="#ef4444" data-testid="ailaser-before-open-end" />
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
              stroke="#fb923c"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              data-testid="ailaser-before-crossing"
            />
          ))}
        {!thumb &&
          side === 'after' &&
          result.preview.bridgePoints.map((pt, i) => (
            <circle key={`ab-${i}`} cx={pt.x} cy={pt.y} r={dotR * 1.1} fill="#2dd4bf" data-testid="ailaser-after-bridge" />
          ))}
        {!thumb &&
          side === 'after' &&
          result.preview.thinWebPoints.map((pt, i) => (
            <circle key={`aw-${i}`} cx={pt.x} cy={pt.y} r={dotR * 1.0} fill="#facc15" data-testid="ailaser-after-thin-web" />
          ))}
        {side === 'after' &&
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
  const [fit, setFit] = useState<PreviewFit>('full');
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
      return (
        <div className="laser-details ailaser-details" data-testid="ailaser-details">
          <div className="ailaser-scorebar" data-testid="ailaser-scorebar">
            <span className={`ailaser-badge ${r.ready ? 'ready' : 'warn'}`} data-testid="ailaser-ready-badge">
              {r.ready
                ? da
                  ? '✓ 100 % laserklar'
                  : '✓ Laser-ready'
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

          {r.notes.length > 0 && (
            <ul className="laser-notes" data-testid="ailaser-notes">
              {r.notes.map((n, i) => (
                <li key={i}>✓ {n}</li>
              ))}
            </ul>
          )}

          <div className="laser-legend" aria-label={da ? 'Signaturforklaring' : 'Legend'}>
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
              <span className="laser-swatch" style={{ background: ROLE_COLORS.ignore }} /> {da ? 'Ignoreret' : 'Ignored'}
            </span>
            {s.islandsBridged > 0 && (
              <span className="laser-legend-item">
                <span className="laser-swatch" style={{ background: '#2dd4bf' }} /> {da ? 'Stensil-broer' : 'Stencil bridges'}
              </span>
            )}
            {s.thinWebsCount > 0 && (
              <span className="laser-legend-item">
                <span className="laser-swatch" style={{ background: '#facc15' }} /> {da ? 'Tynd bro' : 'Thin web'}
              </span>
            )}
          </div>
        </div>
      );
    },
    [da, fit, options.layerRoles],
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
      previewResetKey: fit,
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
        item.result ? <AiLaserPreviewSvg result={item.result.res} side={side} fit={fit} viewport={viewport} da={da} /> : null,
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
    [configKey, outputKey, columns, process, renderDetails, options, fit, da],
  );

  return (
    <BatchFileStudio<AiLaserItemResult>
      operation={operation}
      initialSources={initialSources}
      uiLang={uiLang}
      onClose={onClose}
      onDownload={onDownload}
      onLog={onLog}
    />
  );
}
