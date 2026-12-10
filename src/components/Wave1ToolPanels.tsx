import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Point2D } from '@geom/index';
import {
  type AppLanguage,
  AssociativeArrayMeta,
  CadDocument,
  CadEntity,
  CadUnit,
  CameraState,
  NamedView,
  createPathArray,
  createPolarArray,
  createRectangularArray,
  entityBBox,
  friendlyEntityTypeName,
  parseNumberExpr,
  purgeDocument,
  updateAssociativeArray,
} from '@core/index';
import type { UxCanvasOverlay, UxInspectMarker } from '@renderer/index';
import { boundsToPaddedWindow, fitWindowInCurrentCanvas } from '../libs/ui/fitAroundPanels';
import { NumberInput } from './NumberInput';
import { ToolDock, type ToolPanelId } from './ToolDock';
import { CountDialog, PreflightDialog, TraceDialog } from './CompareDataDialogs';
import type { CommandOutcomeBanner } from './CommandOutcomeBar';

export interface FindMatchItem {
  key: string;
  entityId: string;
  layer: string;
  entityType: string;
  field: 'text' | 'dimOverride' | 'tableTitle' | 'tableCell' | 'attribute';
  rowIdx?: number;
  colIdx?: number;
  attrTag?: string;
  occurrenceIdx: number;
  matchStart: number;
  matchLength: number;
  fullText: string;
  snippet: string;
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

function makeSnippet(text: string, start: number, len: number): string {
  const flat = text.replace(/\s+/g, ' ');
  if (flat.length <= 46) return flat;
  const from = Math.max(0, start - 14);
  const to = Math.min(flat.length, start + len + 20);
  return `${from > 0 ? '…' : ''}${flat.slice(from, to)}${to < flat.length ? '…' : ''}`;
}

/**
 * Pure, testable text match collector used by FindReplacePanel.
 * Returns one addressable entry per occurrence across TEXT, MTEXT, LEADER, DIMENSION overrides, TABLE cells, and INSERT attributes.
 */
export function findTextMatches(
  doc: CadDocument,
  query: string,
  matchCase: boolean,
  scopeIds?: ReadonlySet<string>,
): FindMatchItem[] {
  if (!query) return [];
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(esc, matchCase ? 'g' : 'gi');
  const matches: FindMatchItem[] = [];

  const scanString = (
    ent: CadEntity,
    field: FindMatchItem['field'],
    str: string,
    extra: { rowIdx?: number; colIdx?: number; attrTag?: string } = {},
  ) => {
    if (!str) return;
    re.lastIndex = 0;
    let occ = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(str)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const bbox = entityBBox(ent, doc);
      matches.push({
        key: `${ent.id}:${field}:${extra.rowIdx ?? ''}:${extra.colIdx ?? ''}:${extra.attrTag ?? ''}:${occ}`,
        entityId: ent.id,
        layer: ent.layer,
        entityType: ent.type.toUpperCase(),
        field,
        rowIdx: extra.rowIdx,
        colIdx: extra.colIdx,
        attrTag: extra.attrTag,
        occurrenceIdx: occ,
        matchStart: m.index,
        matchLength: m[0].length,
        fullText: str,
        snippet: makeSnippet(str, m.index, m[0].length),
        bbox,
      });
      occ++;
      if (matches.length >= 2000) return;
    }
  };

  for (const e of doc.entities) {
    if (scopeIds && scopeIds.size > 0 && !scopeIds.has(e.id)) continue;
    if (e.type === 'text' || e.type === 'mtext' || e.type === 'leader') {
      scanString(e, 'text', e.text);
    } else if (e.type === 'dimension' && e.textOverride) {
      scanString(e, 'dimOverride', e.textOverride);
    } else if (e.type === 'table') {
      if (e.title) scanString(e, 'tableTitle', e.title);
      for (let r = 0; r < e.cells.length; r++) {
        for (let c = 0; c < e.cells[r].length; c++) {
          scanString(e, 'tableCell', e.cells[r][c], { rowIdx: r, colIdx: c });
        }
      }
    } else if (e.type === 'insert' && e.attributes) {
      for (const [tag, val] of Object.entries(e.attributes)) {
        if (typeof val === 'string') {
          scanString(e, 'attribute', val, { attrTag: tag });
        }
      }
    }
    if (matches.length >= 2000) break;
  }
  return matches;
}

/**
 * Pure single-occurrence replacement preserving all other occurrences and entities.
 */
export function replaceSingleTextMatch(
  doc: CadDocument,
  item: FindMatchItem,
  replacement: string,
): { doc: CadDocument; changed: boolean } {
  let changed = false;
  const splice = (src: string): string => {
    if (item.matchStart < 0 || item.matchStart + item.matchLength > src.length) return src;
    changed = true;
    return src.slice(0, item.matchStart) + replacement + src.slice(item.matchStart + item.matchLength);
  };

  const entities = doc.entities.map((e) => {
    if (e.id !== item.entityId) return e;
    if (item.field === 'text' && (e.type === 'text' || e.type === 'mtext' || e.type === 'leader')) {
      return { ...e, text: splice(e.text) };
    }
    if (item.field === 'dimOverride' && e.type === 'dimension' && e.textOverride) {
      return { ...e, textOverride: splice(e.textOverride) };
    }
    if (item.field === 'tableTitle' && e.type === 'table' && e.title) {
      return { ...e, title: splice(e.title) };
    }
    if (
      item.field === 'tableCell' &&
      e.type === 'table' &&
      item.rowIdx !== undefined &&
      item.colIdx !== undefined &&
      e.cells[item.rowIdx]?.[item.colIdx] !== undefined
    ) {
      const cells = e.cells.map((row, ri) =>
        ri === item.rowIdx ? row.map((cell, ci) => (ci === item.colIdx ? splice(cell) : cell)) : row,
      );
      return { ...e, cells };
    }
    if (item.field === 'attribute' && e.type === 'insert' && item.attrTag && e.attributes?.[item.attrTag] !== undefined) {
      return {
        ...e,
        attributes: {
          ...e.attributes,
          [item.attrTag]: splice(e.attributes[item.attrTag]),
        },
      };
    }
    return e;
  });

  return { doc: changed ? { ...doc, entities } : doc, changed };
}

/**
 * Pure replace-all helper sharing the exact same entity/field coverage as `findTextMatches`.
 */
export function replaceAllTextMatches(
  doc: CadDocument,
  query: string,
  replacement: string,
  matchCase: boolean,
  scopeIds?: ReadonlySet<string>,
): { doc: CadDocument; count: number; changedIds: string[] } {
  if (!query) return { doc, count: 0, changedIds: [] };
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(esc, matchCase ? 'g' : 'gi');
  let count = 0;
  const changedIdSet = new Set<string>();

  const replaceIn = (str: string, id: string): string => {
    const found = str.match(re)?.length ?? 0;
    if (found === 0) return str;
    count += found;
    changedIdSet.add(id);
    return str.replace(re, () => replacement);
  };

  const entities = doc.entities.map((e) => {
    if (scopeIds && scopeIds.size > 0 && !scopeIds.has(e.id)) return e;
    if (e.type === 'text' || e.type === 'mtext' || e.type === 'leader') {
      const next = replaceIn(e.text, e.id);
      return next === e.text ? e : { ...e, text: next };
    }
    if (e.type === 'dimension' && e.textOverride) {
      const next = replaceIn(e.textOverride, e.id);
      return next === e.textOverride ? e : { ...e, textOverride: next };
    }
    if (e.type === 'table') {
      const nextTitle = e.title ? replaceIn(e.title, e.id) : e.title;
      let cellChanged = false;
      const nextCells = e.cells.map((row) =>
        row.map((c) => {
          const nc = replaceIn(c, e.id);
          if (nc !== c) cellChanged = true;
          return nc;
        }),
      );
      if (nextTitle === e.title && !cellChanged) return e;
      return { ...e, title: nextTitle, cells: nextCells };
    }
    if (e.type === 'insert' && e.attributes) {
      let attrChanged = false;
      const nextAttrs: Record<string, string> = { ...e.attributes };
      for (const [tag, val] of Object.entries(e.attributes)) {
        if (typeof val === 'string') {
          const nv = replaceIn(val, e.id);
          if (nv !== val) {
            nextAttrs[tag] = nv;
            attrChanged = true;
          }
        }
      }
      return attrChanged ? { ...e, attributes: nextAttrs } : e;
    }
    return e;
  });

  return { doc: count > 0 ? { ...doc, entities } : doc, count, changedIds: [...changedIdSet] };
}

interface FindReplacePanelProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  uiLang: AppLanguage;
  onClose: () => void;
  onSelectIds: (ids: Set<string>) => void;
  onZoomWindow: (p1: Point2D, p2: Point2D) => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean, undoLabel?: string) => void;
  onLog: (lines: string[]) => void;
  onUxOverlayChange: (overlay: UxCanvasOverlay | null) => void;
  onPublishOutcome: (outcome: Omit<CommandOutcomeBanner, 'id'>) => void;
}

export const FindReplacePanel: React.FC<FindReplacePanelProps> = ({
  doc,
  selectedIds,
  uiLang,
  onClose,
  onSelectIds,
  onZoomWindow,
  onCommitDoc,
  onLog,
  onUxOverlayChange,
  onPublishOutcome,
}) => {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [useSelection, setUseSelection] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const scopeIds = useSelection && selectedIds.size > 0 ? selectedIds : undefined;
  const matches = useMemo(
    () => findTextMatches(doc, query, matchCase, scopeIds),
    [doc, query, matchCase, scopeIds],
  );
  const safeIdx = matches.length > 0 ? Math.min(activeIdx, matches.length - 1) : 0;
  const activeMatch = matches[safeIdx] ?? null;

  useEffect(() => {
    if (matches.length === 0) {
      onUxOverlayChange(null);
      return;
    }
    const highlightIds = new Set(matches.map((m) => m.entityId));
    const markers: UxInspectMarker[] = matches.slice(0, 120).map((m, idx) => ({
      id: m.entityId,
      box: m.bbox ?? undefined,
      kind: 'match',
      label: idx === safeIdx ? `${idx + 1}/${matches.length}` : undefined,
    }));
    onUxOverlayChange({
      highlightIds,
      activeHighlightId: activeMatch?.entityId ?? null,
      markers,
      activeIndex: safeIdx,
    });
  }, [matches, safeIdx, activeMatch?.entityId, onUxOverlayChange]);

  useEffect(() => () => onUxOverlayChange(null), [onUxOverlayChange]);

  const focusMatch = (idx: number, zoom = true) => {
    if (matches.length === 0) return;
    const wrapped = ((idx % matches.length) + matches.length) % matches.length;
    setActiveIdx(wrapped);
    const m = matches[wrapped];
    if (!m) return;
    onSelectIds(new Set([m.entityId]));
    if (zoom && m.bbox) {
      const win = fitWindowInCurrentCanvas(boundsToPaddedWindow(m.bbox, 24));
      onZoomWindow(win[0], win[1]);
    }
  };

  const handleReplaceOne = () => {
    if (!activeMatch) return;
    const target = activeMatch;
    onCommitDoc(
      (d) => replaceSingleTextMatch(d, target, replacement).doc,
      true,
      `Find & Replace ("${query}" → "${replacement}")`,
    );
    onLog([`FIND: Replaced 1 occurrence of "${query}" with "${replacement}".`]);
    onPublishOutcome({
      cmd: 'FIND',
      summary: uiLang === 'da' ? `Erstattede 1 forekomst af "${query}"` : `Replaced 1 occurrence of "${query}"`,
      tone: 'success',
      changedIds: [target.entityId],
      bounds: target.bbox,
    });
  };

  const handleReplaceAll = () => {
    if (!query || matches.length === 0) return;
    const snap = replaceAllTextMatches(doc, query, replacement, matchCase, scopeIds);
    if (snap.count === 0) return;
    onCommitDoc(
      (d) => replaceAllTextMatches(d, query, replacement, matchCase, scopeIds).doc,
      true,
      `Replace All (${snap.count} × "${query}")`,
    );
    onLog([`FIND: Replaced ${snap.count} occurrence(s) of "${query}" with "${replacement}".`]);
    onPublishOutcome({
      cmd: 'FIND',
      summary:
        uiLang === 'da'
          ? `Erstattede ${snap.count} forekomst(er) af "${query}" med "${replacement}"`
          : `Replaced ${snap.count} occurrence(s) of "${query}" with "${replacement}"`,
      tone: 'success',
      changedIds: snap.changedIds,
    });
  };

  return (
    <ToolDock
      id="find"
      title={uiLang === 'da' ? 'Find & erstat' : 'Find & Replace'}
      commandBadge="FIND"
      uiLang={uiLang}
      onClose={onClose}
      footer={
        <div className="tool-dock-footer-row">
          <button
            type="button"
            className="mini-btn"
            disabled={!activeMatch}
            data-testid="find-replace-one"
            onClick={handleReplaceOne}
          >
            {uiLang === 'da' ? 'Erstat' : 'Replace'}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!query || matches.length === 0}
            data-testid="find-replace-all"
            onClick={handleReplaceAll}
          >
            {uiLang === 'da' ? `Erstat alle (${matches.length})` : `Replace All (${matches.length})`}
          </button>
        </div>
      }
    >
      <div className="tool-dock-form">
        <label>
          {uiLang === 'da' ? 'Find tekst' : 'Find What'}
          <input
            type="text"
            data-autofocus="true"
            data-testid="find-query-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && matches.length > 0) {
                e.preventDefault();
                focusMatch(e.shiftKey ? safeIdx - 1 : safeIdx + 1);
              }
            }}
            placeholder="TEXT, MTEXT, LEADER, TABLE, DIM, ATTR..."
          />
        </label>
        <label>
          {uiLang === 'da' ? 'Erstat med' : 'Replace With'}
          <input
            type="text"
            data-testid="find-replace-input"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
          />
        </label>
        <div className="tool-dock-inline-options">
          <label className="check-inline">
            <input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} />
            {uiLang === 'da' ? 'Skeln store/små' : 'Match Case'}
          </label>
          <label className="check-inline" title={selectedIds.size === 0 ? 'Select objects on canvas first' : undefined}>
            <input
              type="checkbox"
              disabled={selectedIds.size === 0}
              checked={useSelection && selectedIds.size > 0}
              onChange={(e) => setUseSelection(e.target.checked)}
            />
            {uiLang === 'da' ? `Kun markering (${selectedIds.size})` : `Selection (${selectedIds.size})`}
          </label>
        </div>

        <div className="tool-dock-nav-bar" data-testid="find-match-nav">
          <span className="tool-dock-nav-count" data-testid="find-match-count">
            {matches.length === 0
              ? query
                ? uiLang === 'da'
                  ? '0 træffere'
                  : '0 matches'
                : uiLang === 'da'
                  ? 'Skriv for at søge'
                  : 'Type to search'
              : `${safeIdx + 1} / ${matches.length}`}
          </span>
          <div className="tool-dock-nav-btns">
            <button
              type="button"
              className="mini-btn"
              disabled={matches.length === 0}
              data-testid="find-prev-btn"
              onClick={() => focusMatch(safeIdx - 1)}
              title={uiLang === 'da' ? 'Forrige (Shift+Enter)' : 'Previous (Shift+Enter)'}
            >
              ‹
            </button>
            <button
              type="button"
              className="mini-btn"
              disabled={matches.length === 0}
              data-testid="find-next-btn"
              onClick={() => focusMatch(safeIdx + 1)}
              title={uiLang === 'da' ? 'Næste (Enter)' : 'Next (Enter)'}
            >
              ›
            </button>
            <button
              type="button"
              className="mini-btn"
              disabled={!activeMatch?.bbox}
              data-testid="find-zoom-btn"
              onClick={() => focusMatch(safeIdx, true)}
            >
              {uiLang === 'da' ? 'Zoom' : 'Zoom'}
            </button>
          </div>
        </div>

        {matches.length > 0 && (
          <div ref={listRef} className="tool-dock-match-list" data-testid="find-match-list">
            {matches.slice(0, 100).map((m, i) => (
              <button
                key={m.key}
                type="button"
                className={`tool-dock-match-row${i === safeIdx ? ' active' : ''}`}
                data-testid={`find-match-row-${i}`}
                onClick={() => focusMatch(i, true)}
              >
                <span className="tool-dock-match-layer">{m.layer}</span>
                <span className="tool-dock-match-snippet">{m.snippet}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </ToolDock>
  );
};

interface NamedViewsPanelProps {
  views: NamedView[];
  uiLang: AppLanguage;
  onClose: () => void;
  onSave: (name: string) => void;
  onRestore: (cam: CameraState) => void;
  onDelete: (id: string) => void;
}

export const NamedViewsPanel: React.FC<NamedViewsPanelProps> = ({
  views,
  uiLang,
  onClose,
  onSave,
  onRestore,
  onDelete,
}) => {
  const [name, setName] = useState(`View_${views.length + 1}`);
  return (
    <ToolDock
      id="views"
      title={uiLang === 'da' ? 'Gemte udsnit' : 'Named Views'}
      commandBadge="VIEW"
      subtitle={uiLang === 'da' ? 'Skift udsnit uden at lukke panelet' : 'Jump between saved views while inspecting'}
      uiLang={uiLang}
      onClose={onClose}
    >
      <div className="tool-dock-form">
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            data-autofocus="true"
            style={{ flex: 1, minWidth: 0 }}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={uiLang === 'da' ? 'Navn på udsnit…' : 'Bookmark name…'}
          />
          <button
            type="button"
            className="btn-primary"
            style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
            disabled={!name.trim()}
            onClick={() => {
              onSave(name.trim());
              setName(`View_${views.length + 2}`);
            }}
          >
            + Save Current View
          </button>
        </div>
        {views.length === 0 ? (
          <p className="prop-hint">
            {uiLang === 'da'
              ? 'Ingen gemte udsnit endnu. Gem nuværende pan/zoom for 1-kliks navigation.'
              : 'No saved views yet. Save your current pan/zoom position for 1-click navigation.'}
          </p>
        ) : (
          <div className="layer-list">
            {views.map((v) => (
              <div
                key={v.id}
                className="layer-card"
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                onDoubleClick={() => onRestore(v.camera)}
              >
                <div style={{ minWidth: 0 }}>
                  <strong>{v.name}</strong>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    ({v.camera.x.toFixed(1)}, {v.camera.y.toFixed(1)}) · {Math.round(v.camera.zoom * 100)}%
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center' }}>
                  <button
                    type="button"
                    className="mini-btn accent"
                    style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                    onClick={() => onRestore(v.camera)}
                  >
                    Go To
                  </button>
                  <button type="button" className="mini-btn" style={{ flexShrink: 0 }} onClick={() => onDelete(v.id)}>
                    ×
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </ToolDock>
  );
};

export const QuickCalcPanel: React.FC<{ uiLang: AppLanguage; onClose: () => void }> = ({ uiLang, onClose }) => {
  const [expr, setExpr] = useState('25.4 * 12');
  const [uVal, setUVal] = useState(100);
  const [fromU, setFromU] = useState<CadUnit>('mm');
  const [toU, setToU] = useState<CadUnit>('in');

  const result = parseNumberExpr(expr);
  const toMm: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
  const converted = (uVal * toMm[fromU]) / toMm[toU];

  return (
    <ToolDock
      id="calc"
      title={uiLang === 'da' ? 'QuickCalc & Enheder' : 'CAD QuickCalc'}
      commandBadge="CAL"
      uiLang={uiLang}
      onClose={onClose}
    >
      <div className="tool-dock-form">
        <label>
          {uiLang === 'da' ? 'Regneudtryk (fx 1250/4 + 32.5)' : 'Arithmetic Expression (e.g. 1250/4 + 32.5)'}
          <input type="text" data-autofocus="true" value={expr} onChange={(e) => setExpr(e.target.value)} />
        </label>
        <div className="prop-kv" style={{ background: 'var(--bg-chrome)', padding: '8px 10px', borderRadius: 4 }}>
          <span>{uiLang === 'da' ? 'Resultat' : 'Result'}</span>
          <strong style={{ color: 'var(--green)', fontSize: 14 }}>
            {result !== null ? Number(result.toFixed(6)) : 'Invalid expression'}
          </strong>
        </div>
        <div className="prop-section-title" style={{ marginTop: 8 }}>
          {uiLang === 'da' ? 'Enhedsomregner' : 'Engineering Unit Converter'}
        </div>
        <div className="grid-2">
          <label>
            {uiLang === 'da' ? 'Værdi' : 'Value'}
            <NumberInput value={uVal} onChange={(e) => setUVal(Number(e.target.value))} />
          </label>
          <label>
            {uiLang === 'da' ? 'Fra' : 'From'}
            <select value={fromU} onChange={(e) => setFromU(e.target.value as CadUnit)}>
              <option value="mm">mm</option>
              <option value="cm">cm</option>
              <option value="m">m</option>
              <option value="in">in</option>
              <option value="ft">ft</option>
            </select>
          </label>
          <label>
            {uiLang === 'da' ? 'Til' : 'To'}
            <select value={toU} onChange={(e) => setToU(e.target.value as CadUnit)}>
              <option value="mm">mm</option>
              <option value="cm">cm</option>
              <option value="m">m</option>
              <option value="in">in</option>
              <option value="ft">ft</option>
            </select>
          </label>
          <div className="prop-kv" style={{ alignSelf: 'end', padding: '6px 8px', background: 'var(--bg-chrome)', borderRadius: 4 }}>
            <span>{uiLang === 'da' ? 'Omregnet' : 'Converted'}</span>
            <strong style={{ color: 'var(--accent)' }}>
              {converted.toFixed(4)} {toU}
            </strong>
          </div>
        </div>
      </div>
    </ToolDock>
  );
};

interface PurgePanelProps {
  doc: CadDocument;
  uiLang: AppLanguage;
  onClose: () => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean, undoLabel?: string) => void;
  onLog: (lines: string[]) => void;
  onPublishOutcome: (outcome: Omit<CommandOutcomeBanner, 'id'>) => void;
}

export const PurgePanel: React.FC<PurgePanelProps> = ({
  doc,
  uiLang,
  onClose,
  onCommitDoc,
  onLog,
  onPublishOutcome,
}) => {
  const candidates = useMemo(() => purgeDocument(doc), [doc]);
  const [checkedLayers, setCheckedLayers] = useState<Set<string>>(() => new Set(candidates.removedLayers));
  const [checkedBlocks, setCheckedBlocks] = useState<Set<string>>(() => new Set(candidates.removedBlocks));

  // Keep selections synced with live doc candidates
  useEffect(() => {
    setCheckedLayers((prev) => {
      const valid = new Set(candidates.removedLayers);
      const next = new Set<string>();
      for (const l of candidates.removedLayers) {
        if (prev.size === 0 || prev.has(l)) next.add(l);
      }
      return valid.size === 0 ? new Set() : next;
    });
    setCheckedBlocks((prev) => {
      const valid = new Set(candidates.removedBlocks);
      const next = new Set<string>();
      for (const b of candidates.removedBlocks) {
        if (prev.size === 0 || prev.has(b)) next.add(b);
      }
      return valid.size === 0 ? new Set() : next;
    });
  }, [candidates.removedLayers, candidates.removedBlocks]);

  const totalCandidates = candidates.removedLayers.length + candidates.removedBlocks.length;
  const selectedTotal = checkedLayers.size + checkedBlocks.size;

  const handlePurge = () => {
    if (selectedTotal === 0) return;
    const layerFilter = new Set(checkedLayers);
    const blockFilter = new Set(checkedBlocks);
    const preview = purgeDocument(doc, { layers: layerFilter, blocks: blockFilter });
    const count = preview.removedLayers.length + preview.removedBlocks.length;
    if (count === 0) return;
    onCommitDoc(
      (d) => purgeDocument(d, { layers: layerFilter, blocks: blockFilter }).doc,
      true,
      `Purge (${count} unused)`,
    );
    const details = [
      ...preview.removedLayers.map((l) => `Layer: ${l}`),
      ...preview.removedBlocks.map((b) => `Block: ${b}`),
    ];
    onLog([
      `PURGE: Removed ${preview.removedLayers.length} unused layer(s) and ${preview.removedBlocks.length} unused block(s).`,
    ]);
    onPublishOutcome({
      cmd: 'PURGE',
      summary:
        uiLang === 'da'
          ? `Fjernede ${preview.removedLayers.length} ubrugt(e) lag og ${preview.removedBlocks.length} blok(ke).`
          : `Removed ${preview.removedLayers.length} unused layer(s) and ${preview.removedBlocks.length} unused block(s).`,
      tone: 'success',
      details,
    });
  };

  return (
    <ToolDock
      id="purge"
      title={uiLang === 'da' ? 'Ryd ubrugte (Purge)' : 'Purge Unused'}
      commandBadge="PURGE"
      subtitle={
        uiLang === 'da'
          ? 'Vælg hvilke ubrugte lag og blokke der skal fjernes'
          : 'Choose which unused layers and block definitions to remove'
      }
      uiLang={uiLang}
      onClose={onClose}
      footer={
        <div className="tool-dock-footer-row">
          <button type="button" className="mini-btn" onClick={onClose}>
            {uiLang === 'da' ? 'Luk' : 'Close'}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={selectedTotal === 0}
            data-testid="purge-apply-btn"
            onClick={handlePurge}
          >
            {uiLang === 'da' ? `Ryd valgte (${selectedTotal})` : `Purge Selected (${selectedTotal})`}
          </button>
        </div>
      }
    >
      {totalCandidates === 0 ? (
        <p className="prop-hint" data-testid="purge-empty">
          {uiLang === 'da'
            ? '✓ Ingen ubrugte lag eller blokdefinitioner i tegningen.'
            : '✓ No unused layers or block definitions in this drawing.'}
        </p>
      ) : (
        <div className="tool-dock-form">
          {candidates.removedLayers.length > 0 && (
            <div className="purge-section">
              <div className="prop-section-title">
                {uiLang === 'da'
                  ? `Ubrugte lag (${candidates.removedLayers.length})`
                  : `Unused Layers (${candidates.removedLayers.length})`}
              </div>
              {candidates.removedLayers.map((layer) => (
                <label key={layer} className="check-inline purge-item">
                  <input
                    type="checkbox"
                    checked={checkedLayers.has(layer)}
                    onChange={(e) => {
                      setCheckedLayers((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(layer);
                        else next.delete(layer);
                        return next;
                      });
                    }}
                  />
                  <span>{layer}</span>
                </label>
              ))}
            </div>
          )}
          {candidates.removedBlocks.length > 0 && (
            <div className="purge-section">
              <div className="prop-section-title">
                {uiLang === 'da'
                  ? `Ubrugte blokke (${candidates.removedBlocks.length})`
                  : `Unused Blocks (${candidates.removedBlocks.length})`}
              </div>
              {candidates.removedBlocks.map((blk) => (
                <label key={blk} className="check-inline purge-item">
                  <input
                    type="checkbox"
                    checked={checkedBlocks.has(blk)}
                    onChange={(e) => {
                      setCheckedBlocks((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(blk);
                        else next.delete(blk);
                        return next;
                      });
                    }}
                  />
                  <span>{blk}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </ToolDock>
  );
};

const QSELECT_ENTITY_TYPES: readonly CadEntity['type'][] = [
  'line', 'polyline', 'circle', 'arc', 'ellipse', 'spline', 'mline', 'wipeout', 'table', 'image', 'pdfunderlay',
  'hatch', 'gradient', 'region', 'dimension', 'tolerance', 'arctext', 'text', 'mtext', 'leader', 'insert', 'xref',
  'point', 'xline', 'ray', 'donut',
];

export const ARRAY_PREVIEW_CAP = 250;

/**
 * Pure live ghost-preview generator for ArrayPanel (capped at 250 entities for 120 FPS).
 */
export function computeArrayGhostPreview(
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  params:
    | { kind: 'rect'; rows: number; cols: number; rowSp: number; colSp: number }
    | { kind: 'polar'; center: Point2D; count: number; fillDeg: number; rotateItems: boolean }
    | { kind: 'path'; pathId: string; pathMode: 'count' | 'distance'; pathVal: number; pathAlign: boolean },
  editArrayId?: string,
): { ghosts: CadEntity[]; totalCopies: number; truncated: boolean } {
  if (editArrayId) {
    const patch: Partial<AssociativeArrayMeta> =
      params.kind === 'rect'
        ? { rows: Math.max(1, Math.min(100, Math.round(params.rows))), cols: Math.max(1, Math.min(100, Math.round(params.cols))), rowSpacing: params.rowSp, colSpacing: params.colSp }
        : params.kind === 'polar'
          ? { center: params.center, count: Math.max(2, Math.min(360, Math.round(params.count))), fillAngleDeg: params.fillDeg, rotateItems: params.rotateItems }
          : params.pathMode === 'distance'
            ? { pathSpacing: params.pathVal, rotateItems: params.pathAlign }
            : { count: Math.max(2, Math.round(params.pathVal)), rotateItems: params.pathAlign };
    const updated = updateAssociativeArray(doc, editArrayId, patch);
    const members = updated.doc.entities.filter((e) => e.arrayMeta?.arrayId === editArrayId);
    const totalCopies = members.length;
    return {
      ghosts: members.slice(0, ARRAY_PREVIEW_CAP),
      totalCopies,
      truncated: totalCopies > ARRAY_PREVIEW_CAP,
    };
  }

  const sources = doc.entities.filter((e) => selectedIds.has(e.id));
  if (sources.length === 0) return { ghosts: [], totalCopies: 0, truncated: false };

  let copies: CadEntity[] = [];
  if (params.kind === 'rect') {
    const r = Math.max(1, Math.min(100, Math.round(params.rows)));
    const c = Math.max(1, Math.min(100, Math.round(params.cols)));
    const totalEst = Math.max(0, r * c - 1) * sources.length;
    if (totalEst > ARRAY_PREVIEW_CAP) {
      // Bound generation so huge 100x100 inputs stay instant
      const maxCells = Math.max(2, Math.ceil(ARRAY_PREVIEW_CAP / Math.max(1, sources.length)) + 1);
      const boundedCols = Math.min(c, maxCells);
      const boundedRows = Math.min(r, Math.max(1, Math.ceil(maxCells / Math.max(1, boundedCols))));
      copies = createRectangularArray(sources, boundedRows, boundedCols, params.rowSp, params.colSp).slice(0, ARRAY_PREVIEW_CAP);
      return { ghosts: copies, totalCopies: totalEst, truncated: true };
    }
    copies = createRectangularArray(sources, r, c, params.rowSp, params.colSp);
  } else if (params.kind === 'polar') {
    const n = Math.max(2, Math.min(360, Math.round(params.count)));
    if (!Number.isFinite(params.center.x) || !Number.isFinite(params.center.y) || params.fillDeg === 0) {
      return { ghosts: [], totalCopies: 0, truncated: false };
    }
    copies = createPolarArray(sources, params.center, n, params.fillDeg, params.rotateItems, doc);
  } else {
    const pathEnt = doc.entities.find((e) => e.id === params.pathId);
    if (!pathEnt || !(params.pathVal > 0)) return { ghosts: [], totalCopies: 0, truncated: false };
    copies = createPathArray(sources, pathEnt, doc, params.pathMode, params.pathVal, params.pathAlign);
  }

  const totalCopies = copies.length;
  return {
    ghosts: copies.slice(0, ARRAY_PREVIEW_CAP),
    totalCopies,
    truncated: totalCopies > ARRAY_PREVIEW_CAP,
  };
}

interface ArrayPanelProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  defaultCenter: Point2D;
  uiLang: AppLanguage;
  editArrayId?: string;
  pickedCenter?: { x: number; y: number; seq: number } | null;
  pickedPathId?: { id: string; seq: number } | null;
  pickingKind?: 'array-center' | 'array-path' | null;
  onStartPickCenter: () => void;
  onStartPickPath: () => void;
  onRect: (rows: number, cols: number, rowSp: number, colSp: number) => void;
  onPolar: (center: Point2D, count: number, fillDeg: number, rotateItems: boolean) => void;
  onPath: (pathEntityId: string, mode: 'count' | 'distance', value: number, align: boolean) => void;
  onUpdate?: (arrayId: string, patch: Partial<AssociativeArrayMeta>) => void;
  onUxOverlayChange: (overlay: UxCanvasOverlay | null) => void;
  onClose: () => void;
}

export const ArrayPanel: React.FC<ArrayPanelProps> = ({
  doc,
  selectedIds,
  defaultCenter,
  uiLang,
  editArrayId,
  pickedCenter,
  pickedPathId,
  pickingKind,
  onStartPickCenter,
  onStartPickPath,
  onRect,
  onPolar,
  onPath,
  onUpdate,
  onUxOverlayChange,
  onClose,
}) => {
  const editMembers = editArrayId ? doc.entities.filter((e) => e.arrayMeta?.arrayId === editArrayId) : [];
  const editMeta = editMembers[0]?.arrayMeta;
  const defaultArrSp =
    doc.settings.units === 'in'
      ? 2
      : doc.settings.units === 'ft'
        ? 2
        : doc.settings.units === 'm'
          ? 0.5
          : doc.settings.units === 'cm'
            ? 5
            : 50;

  const [mode, setMode] = useState<'rect' | 'polar' | 'path'>(editMeta?.kind ?? 'rect');
  const [rows, setRows] = useState(editMeta?.rows ?? 3);
  const [cols, setCols] = useState(editMeta?.cols ?? 4);
  const [rowSp, setRowSp] = useState(editMeta?.rowSpacing ?? defaultArrSp);
  const [colSp, setColSp] = useState(editMeta?.colSpacing ?? defaultArrSp);
  const [startCenter] = useState(() =>
    editArrayId && editMeta?.kind === 'polar'
      ? (updateAssociativeArray(doc, editArrayId, {}).movedCenter ?? editMeta.center)
      : editMeta?.center,
  );
  const [cx, setCx] = useState(startCenter ? startCenter.x : Number(defaultCenter.x.toFixed(2)));
  const [cy, setCy] = useState(startCenter ? startCenter.y : Number(defaultCenter.y.toFixed(2)));
  const [cxText, setCxText] = useState(() => String(Number(cx.toFixed(4))));
  const [cyText, setCyText] = useState(() => String(Number(cy.toFixed(4))));
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [count, setCount] = useState(editMeta?.count ?? 6);
  const [fillDeg, setFillDeg] = useState(editMeta?.fillAngleDeg ?? 360);
  const [rotateItems, setRotateItems] = useState(editMeta?.rotateItems ?? true);
  const editing = Boolean(editMeta && editArrayId && onUpdate);

  const pathCandidates = useMemo(
    () =>
      doc.entities.filter(
        (e) =>
          !selectedIds.has(e.id) &&
          (e.type === 'line' || e.type === 'polyline' || e.type === 'arc' || e.type === 'circle' || e.type === 'spline'),
      ),
    [doc.entities, selectedIds],
  );
  const [pathId, setPathId] = useState(pathCandidates[0]?.id ?? '');
  const [pathMode, setPathMode] = useState<'count' | 'distance'>('count');
  const editByDistance = editMeta?.kind === 'path' && editMeta.pathMode === 'distance';
  const [pathVal, setPathVal] = useState(editMeta?.kind === 'path' ? (editByDistance ? editMeta.pathSpacing ?? 10 : editMeta.count ?? 8) : 8);
  const editPathMissing = editMeta?.kind === 'path' && !doc.entities.some((e) => e.id === editMeta.pathEntityId);
  const [pathAlign, setPathAlign] = useState(editMeta?.rotateItems ?? true);

  // Sync picked center from canvas OSNAP click
  const lastCenterSeq = useRef(0);
  useEffect(() => {
    if (!pickedCenter || pickedCenter.seq === lastCenterSeq.current) return;
    lastCenterSeq.current = pickedCenter.seq;
    setCx(pickedCenter.x);
    setCy(pickedCenter.y);
    setCxText(String(Number(pickedCenter.x.toFixed(4))));
    setCyText(String(Number(pickedCenter.y.toFixed(4))));
  }, [pickedCenter]);

  // Sync picked path curve from canvas click
  const lastPathSeq = useRef(0);
  useEffect(() => {
    if (!pickedPathId || pickedPathId.seq === lastPathSeq.current) return;
    lastPathSeq.current = pickedPathId.seq;
    setPathId(pickedPathId.id);
  }, [pickedPathId]);

  const fieldChecks: boolean[] = [];
  const centerOk = (t: string) => t.trim() !== '' && Number.isFinite(Number(t));
  const numField = (key: string, value: number, set: (n: number) => void, ok: (n: number) => boolean = () => true) => {
    const raw = drafts[key];
    const valid = raw === undefined || (raw.trim() !== '' && Number.isFinite(Number(raw)) && ok(Number(raw)));
    fieldChecks.push(valid);
    return {
      value: raw ?? String(value),
      'aria-invalid': valid ? undefined : true,
      onChange: (e: { target: { value: string } }) => {
        const v = e.target.value;
        setDrafts((d) => ({ ...d, [key]: v }));
        const n = Number(v);
        if (v.trim() !== '' && Number.isFinite(n) && ok(n)) set(n);
      },
    };
  };

  const paramsValid =
    !fieldChecks.some((v) => !v) &&
    !(mode === 'polar' && !(centerOk(cxText) && centerOk(cyText))) &&
    !(!editing && mode === 'path' && !pathId) &&
    !(editing && editPathMissing);

  const preview = useMemo(() => {
    if (!paramsValid) return { ghosts: [] as CadEntity[], totalCopies: 0, truncated: false };
    if (mode === 'rect') {
      return computeArrayGhostPreview(doc, selectedIds, { kind: 'rect', rows, cols, rowSp, colSp }, editing ? editArrayId : undefined);
    }
    if (mode === 'polar') {
      return computeArrayGhostPreview(doc, selectedIds, { kind: 'polar', center: { x: cx, y: cy }, count, fillDeg, rotateItems }, editing ? editArrayId : undefined);
    }
    return computeArrayGhostPreview(
      doc,
      selectedIds,
      { kind: 'path', pathId: editing ? (editMeta?.pathEntityId ?? '') : pathId, pathMode: editing ? (editByDistance ? 'distance' : 'count') : pathMode, pathVal, pathAlign },
      editing ? editArrayId : undefined,
    );
  }, [paramsValid, mode, doc, selectedIds, rows, cols, rowSp, colSp, cx, cy, count, fillDeg, rotateItems, pathId, pathMode, pathVal, pathAlign, editing, editArrayId, editMeta?.pathEntityId, editByDistance]);

  // Push live PASS 2 ghost preview + polar center marker / path curve highlight to canvas
  useEffect(() => {
    const markers: UxInspectMarker[] = [];
    if (mode === 'polar' && Number.isFinite(cx) && Number.isFinite(cy)) {
      markers.push({ point: { x: cx, y: cy }, kind: 'match', label: uiLang === 'da' ? 'Center' : 'Center' });
    }
    const highlightIds =
      mode === 'path' && (editing ? editMeta?.pathEntityId : pathId)
        ? new Set([editing ? editMeta!.pathEntityId! : pathId])
        : undefined;
    if (preview.ghosts.length === 0 && markers.length === 0 && !highlightIds) {
      onUxOverlayChange(null);
      return;
    }
    onUxOverlayChange({
      ghostEntities: preview.ghosts,
      markers: markers.length > 0 ? markers : undefined,
      highlightIds,
    });
  }, [preview.ghosts, mode, cx, cy, pathId, editing, editMeta, uiLang, onUxOverlayChange]);

  useEffect(() => () => onUxOverlayChange(null), [onUxOverlayChange]);

  const selectedCount = selectedIds.size;
  const formatCandidate = (c: CadEntity, idx: number) =>
    `${friendlyEntityTypeName(c.type)} #${idx + 1} — ${c.layer}`;

  return (
    <ToolDock
      id="array"
      title={
        editing
          ? `Edit Array (${editMembers.length} items)`
          : `Array (${selectedCount} selected object${selectedCount === 1 ? '' : 's'})`
      }
      commandBadge={editing ? 'ARRAYEDIT' : 'ARRAY'}
      subtitle={uiLang === 'da' ? 'Live forhåndsvisning på tegningen' : 'Live preview on canvas before committing'}
      uiLang={uiLang}
      onClose={onClose}
      footer={
        <div className="tool-dock-footer-row">
          <button type="button" className="mini-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            data-testid="array-submit-btn"
            disabled={!paramsValid || (!editing && selectedCount === 0)}
            onClick={() => {
              onUxOverlayChange(null);
              if (editing && editArrayId && onUpdate) {
                if (mode === 'rect') onUpdate(editArrayId, { rows: Math.max(1, Math.round(rows)), cols: Math.max(1, Math.round(cols)), rowSpacing: rowSp, colSpacing: colSp });
                else if (mode === 'polar') onUpdate(editArrayId, { center: { x: cx, y: cy }, count: Math.max(2, Math.round(count)), fillAngleDeg: fillDeg, rotateItems });
                else if (editByDistance) onUpdate(editArrayId, { pathSpacing: pathVal, rotateItems: pathAlign });
                else onUpdate(editArrayId, { count: Math.max(2, Math.round(pathVal)), rotateItems: pathAlign });
                onClose();
                return;
              }
              if (mode === 'rect') onRect(rows, cols, rowSp, colSp);
              else if (mode === 'polar') onPolar({ x: cx, y: cy }, count, fillDeg, rotateItems);
              else if (pathId) onPath(pathId, pathMode, pathVal, pathAlign);
              onClose();
            }}
          >
            {editing ? 'Update Array' : 'Generate Array'}
          </button>
        </div>
      }
    >
      <div className="tool-dock-form">
        <div className="modal-tabs" style={{ padding: 0, borderBottom: '1px solid var(--border)', marginBottom: 4 }}>
          <button type="button" className={mode === 'rect' ? 'active' : ''} disabled={editing && mode !== 'rect'} onClick={() => setMode('rect')}>
            Rectangular
          </button>
          <button type="button" className={mode === 'polar' ? 'active' : ''} disabled={editing && mode !== 'polar'} onClick={() => setMode('polar')}>
            Polar
          </button>
          <button type="button" className={mode === 'path' ? 'active' : ''} disabled={editing && mode !== 'path'} onClick={() => setMode('path')}>
            Path Array
          </button>
        </div>

        <div className="array-preview-pill" data-testid="array-preview-status">
          {preview.totalCopies > 0
            ? preview.truncated
              ? uiLang === 'da'
                ? `Live preview: viser ${ARRAY_PREVIEW_CAP} af ${preview.totalCopies} kopier`
                : `Live preview: showing ${ARRAY_PREVIEW_CAP} of ${preview.totalCopies} copies`
              : uiLang === 'da'
                ? `Live preview: ${preview.totalCopies} ${preview.totalCopies === 1 ? 'kopi' : 'kopier'}`
                : `Live preview: ${preview.totalCopies} ${preview.totalCopies === 1 ? 'copy' : 'copies'}`
            : uiLang === 'da'
              ? 'Juster felterne for at se live preview'
              : 'Adjust values to preview copies on canvas'}
        </div>

        {mode === 'rect' ? (
          <div className="grid-2">
            <label>Rows<NumberInput min={1} max={100} {...numField('rows', rows, setRows, (n) => Number.isInteger(n) && n >= 1 && n <= 100)} /></label>
            <label>Columns<NumberInput min={1} max={100} {...numField('cols', cols, setCols, (n) => Number.isInteger(n) && n >= 1 && n <= 100)} /></label>
            <label>Row Spacing (ΔY)<NumberInput step="any" {...numField('rowSp', rowSp, setRowSp)} /></label>
            <label>Column Spacing (ΔX)<NumberInput step="any" {...numField('colSp', colSp, setColSp)} /></label>
          </div>
        ) : mode === 'polar' ? (
          <div className="grid-2">
            <button
              type="button"
              className={`mini-btn span-2 ${pickingKind === 'array-center' ? 'accent' : ''}`}
              data-testid="array-pick-center-btn"
              onClick={onStartPickCenter}
            >
              {pickingKind === 'array-center'
                ? uiLang === 'da'
                  ? 'Klik centerpunkt på tegningen… (Esc fortryd)'
                  : 'Click center point on canvas… (Esc to cancel)'
                : uiLang === 'da'
                  ? '⌖ Vælg center på tegningen'
                  : '⌖ Pick Center on Canvas'}
            </button>
            <label>Center X<NumberInput step="any" aria-invalid={centerOk(cxText) ? undefined : true} value={cxText} onChange={(e) => { setCxText(e.target.value); setCx(Number(e.target.value)); }} /></label>
            <label>Center Y<NumberInput step="any" aria-invalid={centerOk(cyText) ? undefined : true} value={cyText} onChange={(e) => { setCyText(e.target.value); setCy(Number(e.target.value)); }} /></label>
            <label>Total Items<NumberInput min={2} max={360} {...numField('count', count, setCount, (n) => Number.isInteger(n) && n >= 2 && n <= 360)} /></label>
            <label>Fill Angle (°)<NumberInput step="any" {...numField('fill', fillDeg, setFillDeg, (n) => n !== 0)} /></label>
            <label className="check-inline span-2">
              <input type="checkbox" checked={rotateItems} onChange={(e) => setRotateItems(e.target.checked)} />
              Rotate items as copied
            </label>
          </div>
        ) : editing ? (
          <div className="grid-2">
            {editPathMissing && (
              <p className="span-2" role="alert" style={{ color: 'var(--danger, #f87171)', margin: 0 }}>
                The path curve of this array was erased, so it cannot be updated. Undo the erase, or use Array again on the objects to make a new array.
              </p>
            )}
            <label className="span-2">
              {editByDistance ? 'Spacing distance' : 'Items per object (incl. the original)'}
              <NumberInput min={editByDistance ? undefined : 2} step={editByDistance ? 'any' : 1} {...numField('pathVal', pathVal, setPathVal, (n) => (editByDistance ? n > 0 : Number.isInteger(n) && n >= 2))} />
            </label>
            <label className="check-inline span-2">
              <input type="checkbox" checked={pathAlign} onChange={(e) => setPathAlign(e.target.checked)} />
              Align items tangent to path curve
            </label>
          </div>
        ) : (
          <div className="grid-2">
            <button
              type="button"
              className={`mini-btn span-2 ${pickingKind === 'array-path' ? 'accent' : ''}`}
              data-testid="array-pick-path-btn"
              onClick={onStartPickPath}
            >
              {pickingKind === 'array-path'
                ? uiLang === 'da'
                  ? 'Klik en kurve på tegningen… (Esc fortryd)'
                  : 'Click a curve on canvas… (Esc to cancel)'
                : uiLang === 'da'
                  ? '⌖ Vælg stikurve på tegningen'
                  : '⌖ Pick Path Curve on Canvas'}
            </button>
            <label className="span-2">
              Path Curve (Line / Polyline / Arc / Circle / Spline)
              <select value={pathId} onChange={(e) => setPathId(e.target.value)}>
                {pathCandidates.length === 0 && <option value="">No unselected curve in drawing</option>}
                {pathCandidates.map((c, idx) => (
                  <option key={c.id} value={c.id}>{formatCandidate(c, idx)}</option>
                ))}
              </select>
            </label>
            <label>
              Distribution Mode
              <select value={pathMode} onChange={(e) => setPathMode(e.target.value as 'count' | 'distance')}>
                <option value="count">Divide (Total Items)</option>
                <option value="distance">Measure (Fixed Spacing)</option>
              </select>
            </label>
            <label>
              {pathMode === 'count' ? 'Item Count' : 'Spacing Distance'}
              <NumberInput min={pathMode === 'count' ? 1 : 0.001} step="any" {...numField('pathVal', pathVal, setPathVal, (n) => n > 0)} />
            </label>
            <label className="check-inline span-2">
              <input type="checkbox" checked={pathAlign} onChange={(e) => setPathAlign(e.target.checked)} />
              Align items tangent to path curve
            </label>
          </div>
        )}

        {(fieldChecks.some((v) => !v) || (mode === 'polar' && !(centerOk(cxText) && centerOk(cyText)))) && (
          <p role="alert" style={{ color: 'var(--danger, #f87171)', margin: 0, fontSize: 11 }}>
            Enter a valid number in every field: Rows/Columns a whole number 1–100, Total Items a whole number 2–360, items per object a whole number of at least 2, spacing above 0, Center X/Y a number, Fill Angle not 0.
          </p>
        )}
      </div>
    </ToolDock>
  );
};

interface QSelectPanelProps {
  doc: CadDocument;
  uiLang: AppLanguage;
  onSelect: (ids: Set<string>) => void;
  onUxOverlayChange: (overlay: UxCanvasOverlay | null) => void;
  onClose: () => void;
}

export const QSelectPanel: React.FC<QSelectPanelProps> = ({
  doc,
  uiLang,
  onSelect,
  onUxOverlayChange,
  onClose,
}) => {
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [layerFilter, setLayerFilter] = useState<string>('ALL');

  const matches = useMemo(
    () =>
      doc.entities.filter((e: CadEntity) => {
        if (typeFilter !== 'ALL' && e.type !== typeFilter) return false;
        if (layerFilter !== 'ALL' && e.layer !== layerFilter) return false;
        return true;
      }),
    [doc.entities, typeFilter, layerFilter],
  );

  // Live canvas preview highlight of all matching entities BEFORE clicking Select
  useEffect(() => {
    if (matches.length === 0) {
      onUxOverlayChange(null);
      return;
    }
    onUxOverlayChange({ highlightIds: new Set(matches.map((m) => m.id)) });
  }, [matches, onUxOverlayChange]);

  useEffect(() => () => onUxOverlayChange(null), [onUxOverlayChange]);

  return (
    <ToolDock
      id="qselect"
      title={uiLang === 'da' ? 'Hurtig markering' : 'Quick Select'}
      commandBadge="QSELECT"
      subtitle={uiLang === 'da' ? 'Matchende objekter fremhæves live på tegningen' : 'Matching objects highlight live on canvas'}
      uiLang={uiLang}
      onClose={onClose}
      footer={
        <div className="tool-dock-footer-row">
          <button type="button" className="mini-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            data-testid="qselect-apply-btn"
            disabled={matches.length === 0}
            onClick={() => {
              onSelect(new Set(matches.map((m) => m.id)));
              onClose();
            }}
          >
            Select {matches.length} Object(s)
          </button>
        </div>
      }
    >
      <div className="tool-dock-form">
        <label>
          Object Type
          <select data-testid="qselect-type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="ALL">All Object Types</option>
            {QSELECT_ENTITY_TYPES.map((t) => (
              <option key={t} value={t}>{t.toUpperCase()}</option>
            ))}
          </select>
        </label>
        <label>
          Layer
          <select data-testid="qselect-layer" value={layerFilter} onChange={(e) => setLayerFilter(e.target.value)}>
            <option value="ALL">All Layers</option>
            {doc.layers.map((l) => (
              <option key={l.name} value={l.name}>{l.name}</option>
            ))}
          </select>
        </label>
        <p className="prop-hint" data-testid="qselect-match-count">
          Matching objects highlighted on canvas: <strong>{matches.length}</strong>
        </p>
      </div>
    </ToolDock>
  );
};

export interface ToolDockHostProps {
  panel: { id: ToolPanelId; tab?: string };
  doc: CadDocument;
  selectedIds: Set<string>;
  defaultCenter: Point2D;
  uiLang: AppLanguage;
  editArrayId?: string;
  pickedArrayCenter?: { x: number; y: number; seq: number } | null;
  pickedArrayPathId?: { id: string; seq: number } | null;
  pickingKind?: 'array-center' | 'array-path' | null;
  onStartPickArrayCenter?: () => void;
  onStartPickArrayPath?: () => void;
  onArrayRect?: (rows: number, cols: number, rowSp: number, colSp: number) => void;
  onArrayPolar?: (center: Point2D, count: number, fillDeg: number, rotateItems: boolean) => void;
  onArrayPath?: (pathEntityId: string, mode: 'count' | 'distance', value: number, align: boolean) => void;
  onUpdateArray?: (arrayId: string, patch: Partial<AssociativeArrayMeta>) => void;
  onClose: () => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { onOutcome?: (applied: boolean) => void; undoLabel?: string },
  ) => void;
  onLog: (lines: string[]) => void;
  onSelectIds: (ids: Set<string>) => void;
  onZoomWindow: (p1: Point2D, p2: Point2D) => void;
  onRestoreCamera: (cam: CameraState) => void;
  onSaveNamedView: (name: string) => void;
  onDeleteNamedView: (id: string) => void;
  onStartPlaceTable: (tableEntity: CadEntity, label: string) => void;
  onStartDialogPick: (dialogId: 'count' | 'extract') => void;
  onRunHostAction: (action: string) => void;
  onUxOverlayChange: (overlay: UxCanvasOverlay | null) => void;
  onPublishOutcome: (outcome: Omit<CommandOutcomeBanner, 'id'>) => void;
}

export const ToolDockHost: React.FC<ToolDockHostProps> = ({
  panel,
  doc,
  selectedIds,
  defaultCenter,
  uiLang,
  editArrayId,
  pickedArrayCenter,
  pickedArrayPathId,
  pickingKind,
  onStartPickArrayCenter,
  onStartPickArrayPath,
  onArrayRect,
  onArrayPolar,
  onArrayPath,
  onUpdateArray,
  onClose,
  onCommitDoc,
  onLog,
  onSelectIds,
  onZoomWindow,
  onRestoreCamera,
  onSaveNamedView,
  onDeleteNamedView,
  onStartPlaceTable,
  onStartDialogPick,
  onRunHostAction,
  onUxOverlayChange,
  onPublishOutcome,
}) => {
  const simpleCommit = (patch: (d: CadDocument) => CadDocument, pushUndo = true, undoLabel?: string) => {
    onCommitDoc(patch, pushUndo, undoLabel ? { undoLabel } : undefined);
  };

  if (panel.id === 'array' && onArrayRect && onArrayPolar && onArrayPath) {
    return (
      <ArrayPanel
        doc={doc}
        selectedIds={selectedIds}
        defaultCenter={defaultCenter}
        uiLang={uiLang}
        editArrayId={editArrayId}
        pickedCenter={pickedArrayCenter}
        pickedPathId={pickedArrayPathId}
        pickingKind={pickingKind}
        onStartPickCenter={onStartPickArrayCenter ?? (() => {})}
        onStartPickPath={onStartPickArrayPath ?? (() => {})}
        onRect={onArrayRect}
        onPolar={onArrayPolar}
        onPath={onArrayPath}
        onUpdate={onUpdateArray}
        onUxOverlayChange={onUxOverlayChange}
        onClose={onClose}
      />
    );
  }
  if (panel.id === 'qselect') {
    return (
      <QSelectPanel
        doc={doc}
        uiLang={uiLang}
        onSelect={onSelectIds}
        onUxOverlayChange={onUxOverlayChange}
        onClose={onClose}
      />
    );
  }
  if (panel.id === 'trace') {
    return (
      <ToolDock
        id="trace"
        title={uiLang === 'da' ? 'Gennemgangsspor (Trace)' : 'Review Trace'}
        commandBadge="TRACE"
        uiLang={uiLang}
        onClose={onClose}
      >
        <TraceDialog
          doc={doc}
          modeless
          onClose={onClose}
          onCommitDoc={(patch, pushUndo) => simpleCommit(patch, pushUndo)}
          onLog={onLog}
        />
      </ToolDock>
    );
  }
  if (panel.id === 'find') {
    return (
      <FindReplacePanel
        doc={doc}
        selectedIds={selectedIds}
        uiLang={uiLang}
        onClose={onClose}
        onSelectIds={onSelectIds}
        onZoomWindow={onZoomWindow}
        onCommitDoc={simpleCommit}
        onLog={onLog}
        onUxOverlayChange={onUxOverlayChange}
        onPublishOutcome={onPublishOutcome}
      />
    );
  }
  if (panel.id === 'views') {
    return (
      <NamedViewsPanel
        views={doc.namedViews}
        uiLang={uiLang}
        onClose={onClose}
        onSave={onSaveNamedView}
        onRestore={onRestoreCamera}
        onDelete={onDeleteNamedView}
      />
    );
  }
  if (panel.id === 'calc') {
    return <QuickCalcPanel uiLang={uiLang} onClose={onClose} />;
  }
  if (panel.id === 'purge') {
    return (
      <PurgePanel
        doc={doc}
        uiLang={uiLang}
        onClose={onClose}
        onCommitDoc={simpleCommit}
        onLog={onLog}
        onPublishOutcome={onPublishOutcome}
      />
    );
  }
  if (panel.id === 'count') {
    return (
      <ToolDock
        id="count"
        title={uiLang === 'da' ? 'Optæl objekter & blokke' : 'Count Objects & Blocks'}
        commandBadge="COUNT"
        uiLang={uiLang}
        onClose={onClose}
      >
        <CountDialog
          doc={doc}
          selectedIds={selectedIds}
          modeless
          onClose={onClose}
          onCommitDoc={(patch, pushUndo, opts) => onCommitDoc(patch, pushUndo, opts)}
          onLog={onLog}
          onSelectIds={onSelectIds}
          onZoomWindow={(p1, p2) => {
            const adj = fitWindowInCurrentCanvas([p1, p2]);
            onZoomWindow(adj[0], adj[1]);
          }}
          onStartPlaceTable={onStartPlaceTable}
          onStartDialogPick={onStartDialogPick}
          onRunHostAction={onRunHostAction}
          onUxOverlayChange={onUxOverlayChange}
        />
      </ToolDock>
    );
  }
  if (panel.id === 'preflight') {
    return (
      <ToolDock
        id="preflight"
        title={uiLang === 'da' ? 'Tjek før eksport' : 'Check Drawing Before Export'}
        commandBadge="PREEXPORTAUDIT"
        uiLang={uiLang}
        width="wide"
        onClose={onClose}
      >
        <PreflightDialog
          doc={doc}
          selectedIds={selectedIds}
          modeless
          initialTab={panel.tab}
          onClose={onClose}
          onCommitDoc={(patch, pushUndo, opts) => onCommitDoc(patch, pushUndo, opts)}
          onLog={onLog}
          onSelectIds={onSelectIds}
          onZoomWindow={(p1, p2) => {
            const adj = fitWindowInCurrentCanvas([p1, p2]);
            onZoomWindow(adj[0], adj[1]);
          }}
          onUxOverlayChange={onUxOverlayChange}
          onPublishOutcome={onPublishOutcome}
        />
      </ToolDock>
    );
  }
  return null;
};
