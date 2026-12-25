/**
 * ailaser-gravyrtekst-01: what AI → Laser Studio leaves out of the laser file, named by kind and layer before Apply,
 * with one click to show it (zoom in Before) or, for text, to engrave it. Apply keeps all of it in the drawing.
 */
import React from 'react';
import type { AppLanguage } from '@core/index';
import { trFmt } from '@core/i18n';
import type { AiLaserResult } from '../libs/laser/aiToLaser';
import type { AiLaserLeftOutGroup, AiLaserLeftOutKind, AiLaserTextResult } from '../libs/laser/aiLaserText';

/** Per-file field: engrave the texts of this layer although it is not an engraving layer (a layer with cut geometry). */
export const ENGRAVE_TEXT_FIELD_PREFIX = 'engraveText:';

export function engraveTextLayersFrom(fields: Record<string, string>): string[] {
  return Object.entries(fields).flatMap(([k, v]) => (k.startsWith(ENGRAVE_TEXT_FIELD_PREFIX) && v === '1' ? [k.slice(ENGRAVE_TEXT_FIELD_PREFIX.length)] : []));
}

/** The field patch of the »Engrave« click: a text-only layer becomes ENGRAVE, any other layer engraves its texts. */
export function engraveTextFieldPatch(g: AiLaserLeftOutGroup, layerFieldPrefix: string): Record<string, string> {
  const only = new Set(g.textOnlyLayers ?? []);
  return Object.fromEntries(g.layers.map((l) => (only.has(l) ? [`${layerFieldPrefix}${l}`, 'engrave'] : [`${ENGRAVE_TEXT_FIELD_PREFIX}${l}`, '1'])));
}

const LABELS: Record<AiLaserLeftOutKind, [string, string]> = {
  text: ['1 text ({layers})', '{count} texts ({layers})'],
  dimension: ['1 dimension or leader ({layers})', '{count} dimensions or leaders ({layers})'],
  block: ['1 block ({layers})', '{count} blocks ({layers})'],
  hatch: ['1 hatch ({layers})', '{count} hatches ({layers})'],
  image: ['1 image or underlay ({layers})', '{count} images or underlays ({layers})'],
  ignored: ['1 object on an ignored layer ({layers})', '{count} objects on ignored layers ({layers})'],
  hidden: ['1 hidden object ({layers})', '{count} hidden objects ({layers})'],
  other: ['1 other object ({layers})', '{count} other objects ({layers})'],
};

export function leftOutLine(g: AiLaserLeftOutGroup, lang: AppLanguage): string {
  const [one, many] = LABELS[g.kind];
  return trFmt(g.count === 1 ? one : many, { count: g.count, layers: g.layers.join(', ') }, lang);
}

/** Text for the command line after Apply ('' when nothing was left out). */
export function aiLaserKeptSummary(result: AiLaserResult, lang: AppLanguage): string {
  const n = (result as AiLaserTextResult).text?.leftOutCount ?? 0;
  if (n === 0) return '';
  return n === 1
    ? trFmt('1 object not included stays in the drawing.', {}, lang)
    : trFmt('{count} objects not included stay in the drawing.', { count: n }, lang);
}

export function AiLaserLeftOutPanel({
  result,
  lang,
  activeKey,
  onShow,
  onEngrave,
}: {
  result: AiLaserResult;
  lang: AppLanguage;
  /** Key of the line whose spot the preview shows (`lo-<kind>`). */
  activeKey: string | null;
  onShow: (key: string, g: AiLaserLeftOutGroup) => void;
  onEngrave: (g: AiLaserLeftOutGroup) => void;
}): React.ReactElement | null {
  const info = (result as AiLaserTextResult).text;
  if (!info || info.leftOutCount === 0) return null;
  const t = (s: string, v: Record<string, string | number> = {}) => trFmt(s, v, lang);
  return (
    <div className="laser-notes ailaser-chg-notes" data-testid="ailaser-leftout" role="group" aria-label={t('Not in the laser file — stays in the drawing:')}>
      <div>{t('Not in the laser file — stays in the drawing:')}</div>
      <ul className="laser-notes ailaser-chg-notes">
        {info.leftOut.map((g) => {
          const key = `lo-${g.kind}`;
          return (
            <li key={g.kind} data-testid={`ailaser-leftout-${g.kind}`}>
              <button
                type="button"
                className={`ailaser-note-btn ${activeKey === key ? 'active' : ''}`}
                data-testid={`ailaser-leftout-show-${g.kind}`}
                title={t('Zoom to it in the Before view (click again for the next one)')}
                disabled={g.spots.length === 0}
                onClick={() => onShow(key, g)}
              >
                <span className="ailaser-note-text">{leftOutLine(g, lang)}</span>
                <span className="ailaser-note-pos">{t('Show ›')}</span>
              </button>
              {g.kind === 'text' && (
                <button
                  type="button"
                  className="ailaser-note-btn"
                  data-testid="ailaser-leftout-engrave"
                  title={t('Engrave these texts as single-line strokes on ENGRAVE (never on CUT).')}
                  onClick={() => onEngrave(g)}
                >
                  <span className="ailaser-note-pos">{t('Engrave ›')}</span>
                </button>
              )}
              {g.missingChars && g.missingChars.length > 0 && (
                <span className="bfs-dim"> {t('The single-line font cannot draw: {chars}', { chars: g.missingChars.join(' ') })}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
