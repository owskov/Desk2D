import React, { useMemo, useState } from 'react';
import {
  ALL_LINETYPES,
  STANDARD_LINEWEIGHTS,
  xrefLayerGroups,
  type AppLanguage,
  type CadDocument,
  type LinetypeName,
  type XrefLayerPatch,
} from '@core/index';
import { trFmt } from '@core/i18n';
import { useUiI18n } from './UiLanguageContext';

/** Rows drawn per open Xref before "Show more": a 200-layer Xref stays quick to open and filter. */
const ROWS_PER_PAGE = 60;

interface XrefLayerGroupsProps {
  doc: CadDocument;
  uiLang?: AppLanguage;
  /** The layer list's filter text: Xref layers match on `x|A`. */
  filter: string;
  onUpdateXrefLayer: (xrefName: string, source: string, patch: XrefLayerPatch) => void;
}

/**
 * xref-lag-i-laglisten-01: the layers of each Xref in the layer list, as `x|A`, grouped per Xref and collapsible.
 * They can be turned off, frozen and given another colour, linetype or lineweight in this drawing (the Xref's file is
 * not changed), but never made current, renamed or deleted: those buttons are not offered.
 */
export const XrefLayerGroups: React.FC<XrefLayerGroupsProps> = React.memo(({ doc, uiLang = 'en', filter, onUpdateXrefLayer }) => {
  const { tr } = useUiI18n();
  const groups = xrefLayerGroups(doc);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [shown, setShown] = useState<Record<string, number>>({});
  const needle = filter.trim().toLowerCase();
  const visible = useMemo(() => groups.map((g) => {
    if (!needle) return { group: g, rows: g.layers };
    if (g.name.toLowerCase().includes(needle)) return { group: g, rows: g.layers };
    return { group: g, rows: g.layers.filter((r) => r.qualified.toLowerCase().includes(needle)) };
  }).filter((v) => !needle || v.rows.length > 0), [groups, needle]);
  if (groups.length === 0) return null;
  const toggle = (name: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    return next;
  });
  return (
    <div className="xref-layer-groups" data-testid="xref-layer-groups">
      {visible.map(({ group, rows }) => {
        // A filter opens every group with a match, so a search never hides what it found.
        const isOpen = needle ? true : open.has(group.name);
        const limit = shown[group.name] ?? ROWS_PER_PAGE;
        const insertions = group.ids.length;
        return (
          <div key={group.name} className="xref-layer-group" data-testid={`xref-layer-group-${group.name}`}>
            <button
              type="button"
              className={`layer-states-toggle${isOpen ? ' open' : ''}`}
              aria-expanded={isOpen}
              data-testid="xref-layer-group-toggle"
              onClick={() => toggle(group.name)}
              title={tr('Layers of this Xref: turn off, freeze or change their look in this drawing. The Xref file is not changed.')}
            >
              <span>
                {isOpen ? '▾' : '▸'} {tr('Xref')} {group.name}
                {insertions > 1 ? ` · ${trFmt('{count} insertions', { count: insertions }, uiLang)}` : ''}
                {group.loaded ? '' : ` · ${tr('Unloaded')}`}
              </span>
              <span className="layer-states-count">{needle ? `${rows.length}/${group.layers.length}` : group.layers.length}</span>
            </button>
            {isOpen && (
              <div className="layer-list xref-layer-list">
                {rows.slice(0, limit).map((row) => {
                  const l = row.effective;
                  const set = (patch: XrefLayerPatch) => onUpdateXrefLayer(group.name, row.source, patch);
                  return (
                    <div key={row.qualified} className="layer-card xref-layer-card" data-testid="xref-layer-row" data-layer={row.qualified}>
                      <div className="layer-card-top">
                        <span className="layer-cur-btn" aria-hidden="true" title={tr('An Xref layer cannot be made current, renamed or deleted.')}>⛓</span>
                        <input
                          type="color"
                          className="layer-color-input"
                          value={l.color}
                          onChange={(e) => set({ color: e.target.value })}
                          title={tr('Layer Color')}
                          aria-label={trFmt('Colour of {layer}', { layer: row.qualified }, uiLang)}
                        />
                        <span className="layer-name" title={trFmt('{layer} · from {file}. An Xref layer cannot be made current, renamed or deleted.', { layer: row.qualified, file: group.fileName }, uiLang)}>
                          {row.qualified}
                        </span>
                        <span className="layer-count" title={tr('Objects on this layer in one insertion of the Xref')}>{row.count}</span>
                        <div className="layer-toggles">
                          <button
                            type="button"
                            className={`ltog ${l.visible ? 'on' : 'off'}`}
                            aria-pressed={!l.visible}
                            data-testid="xref-layer-on"
                            onClick={() => set({ visible: !l.visible })}
                            title={l.visible ? tr('Hide Layer (On)') : tr('Show Layer (Off)')}
                          >
                            ☀
                          </button>
                          <button
                            type="button"
                            className={`ltog ${l.frozen ? 'frozen' : ''}`}
                            aria-pressed={l.frozen}
                            data-testid="xref-layer-freeze"
                            onClick={() => set({ frozen: !l.frozen })}
                            title={l.frozen ? tr('Thaw Layer') : tr('Freeze Layer')}
                          >
                            ❄
                          </button>
                        </div>
                      </div>
                      <div className="layer-card-meta">
                        <select
                          value={l.linetype}
                          onChange={(e) => set({ linetype: e.target.value as Exclude<LinetypeName, 'BYLAYER'> })}
                          title={tr('Layer Linetype')}
                        >
                          {ALL_LINETYPES.map((lt) => <option key={lt} value={lt}>{lt}</option>)}
                        </select>
                        <select
                          value={l.lineweight}
                          onChange={(e) => set({ lineweight: parseFloat(e.target.value) })}
                          title={tr('Layer Lineweight')}
                        >
                          {(STANDARD_LINEWEIGHTS.includes(l.lineweight) ? STANDARD_LINEWEIGHTS : [l.lineweight, ...STANDARD_LINEWEIGHTS]).map((w) => (
                            <option key={w} value={w}>{w.toFixed(2)} mm</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  );
                })}
                {rows.length > limit && (
                  <button
                    type="button"
                    className="mini-btn"
                    data-testid="xref-layer-more"
                    onClick={() => setShown((s) => ({ ...s, [group.name]: limit + ROWS_PER_PAGE * 4 }))}
                  >
                    {trFmt('Show more ({count} hidden)', { count: rows.length - limit }, uiLang)}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});
