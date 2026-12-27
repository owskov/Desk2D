import React from 'react';
import { appLanguageTag, type AppLanguage, type CadDocument, type CadEntity } from '@core/index';
import type { NestDuplicateCount, NestNonPartSuspect, NestOpenOutline } from '@cam/index';
import { useUiI18n } from './UiLanguageContext';

// nesting-rodet-fil-01: "Check before cutting" in the Nesting Studio. Says what in the opened drawing would make a
// wrong cutting file (objects drawn twice, outlines that do not close, a title block or drawing frame) with numbers,
// and offers the existing cleanup in one click. Nothing is removed without the user's click.

export type NestSuspectState = 'left-out' | 'included';

export interface NestPrepPanelProps {
  doc: CadDocument;
  dimPrec: number;
  duplicates: NestDuplicateCount;
  outlines: readonly NestOpenOutline[];
  /** Outline keys a cleanup was tried on that are still open. */
  failed: ReadonlyMap<string, 'duplicates' | 'bridge'>;
  suspects: ReadonlyArray<{ suspect: NestNonPartSuspect; state: NestSuspectState; label: string }>;
  /** Chaining tolerance in use when it is above the default (drawing units). */
  bridgeTolerance: number | null;
  defaultTolerance: number;
  notice: string | null;
  onRemoveDuplicates: () => void;
  onBridge: (tolerance: number, outlines: readonly NestOpenOutline[]) => void;
  onResetBridge: () => void;
  onShowOnDrawing?: (outline: NestOpenOutline) => void;
  onSuspect: (suspect: NestNonPartSuspect, next: NestSuspectState) => void;
  /** A remnant sheet that Nest on Remnant can take as the sheet. */
  canNestOnRemnant?: (suspect: NestNonPartSuspect) => boolean;
  onNestOnRemnant?: (suspect: NestNonPartSuspect) => void;
}

const decimalMarkCache = new Map<AppLanguage, string>();
const decimalMarkFor = (lang: AppLanguage): string => {
  const hit = decimalMarkCache.get(lang);
  if (hit !== undefined) return hit;
  const mark = new Intl.NumberFormat(appLanguageTag(lang)).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.';
  decimalMarkCache.set(lang, mark);
  return mark;
};

/** Format a Check-before-cutting number with the UI language's decimal mark (comma in da/de/…, dot in en/zh). */
export const formatPrepNumber = (n: number, prec: number, lang: AppLanguage): string => {
  const s = n.toFixed(Math.max(prec, 2));
  const trimmed = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  const mark = decimalMarkFor(lang);
  return mark === '.' ? trimmed : trimmed.replace('.', mark);
};

/** Engine labels include trailing `(w×h)` dimensions; strip them before rendering `{label} ({w} × {h} {units})` so dimensions appear once. */
export const stripTrailingDims = (label: string): string =>
  label.replace(/\s*\(\d+(?:[.,]\d+)?\s*[×x]\s*\d+(?:[.,]\d+)?\)$/, '');

function entityPath(e: CadEntity): string {
  if (e.type === 'line') return `M${e.p1.x} ${e.p1.y}L${e.p2.x} ${e.p2.y}`;
  if (e.type === 'polyline') return e.vertices.map((v, i) => `${i ? 'L' : 'M'}${v.x} ${v.y}`).join('') + (e.closed ? 'Z' : '');
  if (e.type === 'arc') {
    const ang = (a: number) => ({ x: e.center.x + e.radius * Math.cos(a), y: e.center.y + e.radius * Math.sin(a) });
    const s = ang(e.startAngle);
    const t = ang(e.endAngle);
    const sweep = (((e.clockwise ? e.startAngle - e.endAngle : e.endAngle - e.startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    // The path is in drawing coordinates (the group flips y): sweep-flag 1 is the direction of increasing angle.
    return `M${s.x} ${s.y}A${e.radius} ${e.radius} 0 ${sweep > Math.PI ? 1 : 0} ${e.clockwise ? 0 : 1} ${t.x} ${t.y}`;
  }
  return '';
}

/** The outline as it is drawn, with a red ring where it fails to close (gap or overlap). */
const OutlineThumb: React.FC<{ doc: CadDocument; outline: NestOpenOutline }> = ({ doc, outline }) => {
  const { minX, minY, maxX, maxY } = outline.bbox;
  const size = Math.max(maxX - minX, maxY - minY, 1e-6);
  const pad = size * 0.08;
  const ids = new Set(outline.entityIds);
  const ents = doc.entities.filter((e) => ids.has(e.id));
  const marks = [outline.gap?.at, outline.crossing?.at, outline.overlapAt].filter((p): p is NonNullable<typeof p> => Boolean(p));
  return (
    <svg
      className="nest-prep-thumb"
      viewBox={`${minX - pad} ${-(maxY + pad)} ${maxX - minX + 2 * pad} ${maxY - minY + 2 * pad}`}
      aria-hidden="true"
    >
      <g transform="scale(1,-1)">
        {ents.map((e) => (
          <path key={e.id} d={entityPath(e)} fill="none" stroke="currentColor" strokeWidth={size * 0.012} vectorEffect="non-scaling-stroke" />
        ))}
        {marks.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={size * 0.07} className="nest-prep-mark" fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        ))}
      </g>
    </svg>
  );
};

export const NestPrepPanel: React.FC<NestPrepPanelProps> = ({
  doc,
  dimPrec,
  duplicates,
  outlines,
  failed,
  suspects,
  bridgeTolerance,
  defaultTolerance,
  notice,
  onRemoveDuplicates,
  onBridge,
  onResetBridge,
  onShowOnDrawing,
  onSuspect,
  canNestOnRemnant,
  onNestOnRemnant,
}) => {
  const { lang, tr: __tr, trFmt: __trFmt } = useUiI18n();
  const fmt = (val: number, prec: number) => formatPrepNumber(val, prec, lang);
  const u = doc.settings.units;
  const n = (count: number, one: string, many: string) => __trFmt(count === 1 ? one : many, { count }, 'nestPrep');
  const dupParts = [
    duplicates.lines > 0 ? n(duplicates.lines, '1 line', '{count} lines') : '',
    duplicates.arcs > 0 ? n(duplicates.arcs, '1 arc', '{count} arcs') : '',
    duplicates.circles > 0 ? n(duplicates.circles, '1 circle', '{count} circles') : '',
    duplicates.other > 0 ? n(duplicates.other, '1 other object', '{count} other objects') : '',
  ].filter(Boolean);
  const shown = outlines.slice(0, 5);
  // Several small gaps: one click closes them all, so no button hides below the fold.
  const bridgeable = outlines.filter((o) => o.fix === 'bridge-gap' && o.bridgeTolerance !== undefined);
  const bridgeAllTol = bridgeable.length >= 1 && outlines.length >= 2 ? Math.max(...bridgeable.map((o) => o.bridgeTolerance!)) : null;
  if (duplicates.total === 0 && duplicates.linked === 0 && outlines.length === 0 && suspects.length === 0 && bridgeTolerance === null && !notice) return null;

  return (
    <div className="nest-prep-panel" data-testid="nest-prep-panel" role="region" aria-label={__tr('Check before cutting', 'nestPrep')}>
      <strong className="nest-prep-title">{__tr('Check before cutting', 'nestPrep')}</strong>

      {(duplicates.total > 0 || duplicates.linked > 0) && (
        <div className="nest-prep-item warn" data-testid="nest-prep-duplicates" role="alert">
          <span>
            {duplicates.total > 0 && __trFmt('Drawn twice: {list}. Each copy would be cut again.', { list: dupParts.join(', ') }, 'nestPrep')}
            {duplicates.total > 0 && duplicates.linked > 0 && ' '}
            {duplicates.linked > 0 && (
              <span data-testid="nest-prep-duplicates-linked">
                {n(
                  duplicates.linked,
                  '1 object drawn twice is linked to a dimension, hatch or group: Remove duplicates keeps it, so it is cut twice. Fix it on the drawing.',
                  '{count} objects drawn twice are linked to a dimension, hatch or group: Remove duplicates keeps them, so they are cut twice. Fix them on the drawing.',
                )}
              </span>
            )}
          </span>
          {duplicates.total > 0 && <button
            type="button"
            className="mini-btn accent"
            data-testid="nest-prep-remove-duplicates"
            onClick={onRemoveDuplicates}
            title={__tr('Overkill on the parts: removes objects drawn twice and joins lines that overlap (Ctrl+Z undoes)', 'nestPrep')}
          >
            {__tr('Remove duplicates', 'nestPrep')}
          </button>}
        </div>
      )}

      {suspects.map(({ suspect: s, state, label: rawLabel }) => {
        const label = stripTrailingDims(rawLabel);
        const w = fmt(s.width, dimPrec);
        const h = fmt(s.height, dimPrec);
        const looks = s.kind === 'remnant'
          ? state === 'left-out'
            ? __trFmt('Not nested: {label} ({w} × {h} {units}) looks like a remnant sheet, not a part.', { label, w, h, units: u }, 'nestPrep')
            : __trFmt('{label} ({w} × {h} {units}) looks like a remnant sheet. Nested now, it is cut as a part.', { label, w, h, units: u }, 'nestPrep')
          : s.kind === 'marking'
          ? state === 'left-out'
            ? __trFmt('Left out: {label} ({w} × {h} {units}) lies on a bend or marking layer outside every part, so it is not cut.', { label, w, h, units: u }, 'nestPrep')
            : __trFmt('{label} ({w} × {h} {units}) lies on a bend or marking layer outside every part. Nested now, it is cut as a part.', { label, w, h, units: u }, 'nestPrep')
          : s.kind === 'frame'
          ? state === 'left-out'
            ? __trFmt('Left out: {label} ({w} × {h} {units}) looks like a drawing frame.', { label, w, h, units: u }, 'nestPrep')
            : __trFmt('{label} ({w} × {h} {units}) may be a drawing frame.', { label, w, h, units: u }, 'nestPrep')
          : state === 'left-out'
            ? __trFmt('Left out: {label} ({w} × {h} {units}) looks like a title block.', { label, w, h, units: u }, 'nestPrep')
            : __trFmt('{label} ({w} × {h} {units}) may be a title block.', { label, w, h, units: u }, 'nestPrep');
        const why = [
          s.name ? __trFmt('Name: {name}.', { name: s.name }, 'nestPrep') : '',
          s.remnantText ? __trFmt('Text inside: {name}.', { name: s.remnantText }, 'nestPrep') : '',
          s.remnantEarlier ? __tr('An earlier nesting in this drawing used it as the remnant sheet.', 'nestPrep') : '',
          s.enclosedParts > 0 ? n(s.enclosedParts, '1 part lies inside it.', '{count} parts lie inside it.') : '',
          s.texts > 0 && s.kind !== 'remnant' ? n(s.texts, '1 text inside.', '{count} texts inside.') : '',
        ].filter(Boolean).join(' ');
        return (
          <div
            key={s.key}
            className={`nest-prep-item ${state === 'left-out' ? '' : 'warn'}`}
            data-testid="nest-prep-suspect"
            data-state={state}
            data-kind={s.kind}
            role="status"
          >
            <span>{looks} {why}</span>
            {s.kind === 'remnant' && onNestOnRemnant && canNestOnRemnant?.(s) && (
              <button
                type="button"
                className="mini-btn accent"
                data-testid="nest-prep-nest-on-remnant"
                onClick={() => onNestOnRemnant(s)}
                title={__tr('Nest on Remnant: this outline becomes the sheet, its holes stay free, and the other parts go on it', 'nestPrep')}
              >
                {__tr('Nest on this remnant →', 'nestPrep')}
              </button>
            )}
            <button
              type="button"
              className="mini-btn"
              data-testid="nest-prep-suspect-toggle"
              onClick={() => onSuspect(s, state === 'left-out' ? 'included' : 'left-out')}
            >
              {state === 'left-out' ? __tr('Nest it as a part', 'nestPrep') : __tr('Leave it out', 'nestPrep')}
            </button>
          </div>
        );
      })}

      {bridgeAllTol !== null && (
        <div className="nest-prep-item warn" data-testid="nest-prep-bridge-all-row" role="alert">
          <span>{n(bridgeable.length, '1 outline does not close because of a small gap.', '{count} outlines do not close because of small gaps.')}</span>
          <button
            type="button"
            className="mini-btn accent"
            data-testid="nest-prep-bridge-all"
            onClick={() => onBridge(bridgeAllTol, bridgeable)}
            title={__tr('Auto-chain joins ends that are this close. The drawing is not changed.', 'nestPrep')}
          >
            {__trFmt('Close gaps up to {tol} {units}', { tol: fmt(bridgeAllTol, 3), units: u }, 'nestPrep')}
          </button>
        </div>
      )}

      {shown.map((o) => {
        const w = fmt(o.bbox.maxX - o.bbox.minX, dimPrec);
        const h = fmt(o.bbox.maxY - o.bbox.minY, dimPrec);
        const why: string[] = [];
        if (o.overlap > 0) why.push(__trFmt('2 lines overlap by {length} {units}.', { length: fmt(o.overlap, dimPrec), units: u }, 'nestPrep'));
        if (o.identical > 0) why.push(n(o.identical, '1 line is drawn twice.', '{count} lines are drawn twice.'));
        if (o.linkedDuplicates > 0) {
          why.push(n(o.linkedDuplicates, '1 copy is linked to a dimension, hatch or group, so Remove duplicates keeps it.', '{count} copies are linked to a dimension, hatch or group, so Remove duplicates keeps them.'));
        }
        if (o.crossing) {
          why.push(
            o.crossing.count === 1
              ? __trFmt('2 lines cross and extend {length} {units} past the corner.', { length: fmt(o.crossing.overshoot, dimPrec), units: u }, 'nestPrep')
              : __trFmt('{count} corners have lines that cross past each other (up to {length} {units}).', { count: o.crossing.count, length: fmt(o.crossing.overshoot, dimPrec), units: u }, 'nestPrep'),
          );
        }
        if (o.gap) {
          why.push(__trFmt('2 ends are {gap} {units} apart.', { gap: fmt(o.gap.distance, 3), units: u }, 'nestPrep'));
          why.push(__trFmt('Auto-chain closes gaps up to {tol} {units}.', { tol: fmt(bridgeTolerance ?? defaultTolerance, 3), units: u }, 'nestPrep'));
        }
        if (o.branchPoints > 0) why.push(n(o.branchPoints, '1 point where 3 or more objects meet.', '{count} points where 3 or more objects meet.'));
        const tried = failed.get(o.key);
        return (
          <div key={o.key} className="nest-prep-item warn nest-prep-outline" data-testid="nest-prep-open" data-objects={o.objects} role="alert">
            <OutlineThumb doc={doc} outline={o} />
            <div className="nest-prep-body">
              <span className="nest-prep-what">
                {o.objects === 1
                  ? __trFmt('Outline {w} × {h} {units} does not close (1 object).', { w, h, units: u }, 'nestPrep')
                  : __trFmt('Outline {w} × {h} {units} does not close ({count} objects).', { w, h, units: u, count: o.objects }, 'nestPrep')}{' '}
                {__tr('It is not cut until it closes.', 'nestPrep')}
              </span>
              <span className="nest-prep-why" data-testid="nest-prep-why">{why.join(' ')}</span>
              {o.discPartIds.length > 0 && (
                <span className="nest-prep-discs" data-testid="nest-prep-discs">
                  {n(
                    o.discPartIds.length,
                    '1 loose disc lies inside it, probably its hole. Nested now, it is cut as a separate part.',
                    '{count} loose discs lie inside it, probably its holes. Nested now, they are cut as separate parts.',
                  )}
                </span>
              )}
              {tried && (
                <span className="nest-prep-failed" data-testid="nest-prep-failed">
                  {tried === 'duplicates'
                    ? __tr('Remove duplicates did not close this outline.', 'nestPrep')
                    : __tr('Closing the gap did not close this outline.', 'nestPrep')}
                </span>
              )}
              {o.fix === 'none' && (
                <span className="nest-prep-manual">
                  {o.crossing && !o.gap
                    ? __tr('Show it on the drawing and trim the crossing ends to the corner (TRIM).', 'nestPrep')
                    : o.gap
                      ? __tr('Too wide to close here: show it on the drawing, then draw the missing piece or drag the end onto the other.', 'nestPrep')
                      : __tr('Show it on the drawing and remove the line that crosses or branches off.', 'nestPrep')}
                </span>
              )}
              <div className="nest-prep-actions">
                {o.fix === 'remove-duplicates' && duplicates.total === 0 && (
                  <button type="button" className="mini-btn accent" data-testid="nest-prep-outline-remove" onClick={onRemoveDuplicates}>
                    {__tr('Remove duplicates', 'nestPrep')}
                  </button>
                )}
                {o.fix === 'remove-duplicates' && duplicates.total > 0 && (
                  <span className="nest-prep-hint">{__tr('Remove duplicates above closes it.', 'nestPrep')}</span>
                )}
                {o.fix === 'bridge-gap' && o.bridgeTolerance !== undefined && (
                  <button
                    type="button"
                    className="mini-btn accent"
                    data-testid="nest-prep-bridge"
                    onClick={() => onBridge(o.bridgeTolerance!, [o])}
                    title={__tr('Auto-chain joins ends that are this close. The drawing is not changed.', 'nestPrep')}
                  >
                    {__trFmt('Close gaps up to {tol} {units}', { tol: fmt(o.bridgeTolerance, 3), units: u }, 'nestPrep')}
                  </button>
                )}
                {onShowOnDrawing && (
                  <button type="button" className="mini-btn" data-testid="nest-prep-show" onClick={() => onShowOnDrawing(o)}>
                    {__tr('Show on Drawing', 'nestPrep')}
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
      {outlines.length > shown.length && (
        <div className="nest-prep-item">{n(outlines.length - shown.length, '1 more outline does not close.', '{count} more outlines do not close.')}</div>
      )}

      {bridgeTolerance !== null && (
        <div className="nest-prep-item" data-testid="nest-prep-bridged" role="status">
          <span>{__trFmt('Gaps up to {tol} {units} are closed for nesting. The drawing is unchanged.', { tol: fmt(bridgeTolerance, 3), units: u }, 'nestPrep')}</span>
          <button type="button" className="mini-btn" data-testid="nest-prep-bridge-undo" onClick={onResetBridge}>
            {__tr('Undo', 'nestPrep')}
          </button>
        </div>
      )}

      {notice && (
        <div className="nest-prep-item ok" data-testid="nest-prep-notice" role="status">
          {notice}
        </div>
      )}
    </div>
  );
};
