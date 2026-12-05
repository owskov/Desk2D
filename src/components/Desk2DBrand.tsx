import React from 'react';
import { RIBBON_MARK_14, RIBBON_WORDMARK } from './brandSpec';

/**
 * Canonical in-app Desk2D Ribbon brand lockup.
 * - 14x14 integer pixel-snapped UCS L-Axis D mark (2px walls, 1px cuts, 6x6 symmetric L)
 * - 6px layout gap
 * - 9px-cap outlined Geist-640 SVG wordmark inside an even 12px box (cap-top y=1, baseline y=10, zero .5px flex offset)
 * Adapts automatically across dark (#e8eef6 / #38d9ff) and light (#0f172a / #0277bd) app themes via CSS tokens.
 */
export const Desk2DBrand: React.FC = React.memo(() => (
  <span className="cad-brand-lockup">
    <svg
      className="cad-brand-mark"
      viewBox={RIBBON_MARK_14.viewBox}
      width={RIBBON_MARK_14.width}
      height={RIBBON_MARK_14.height}
      aria-hidden="true"
    >
      <path d={RIBBON_MARK_14.inkPath} fill="var(--brand-ink)" />
      <path d={RIBBON_MARK_14.accentPath} fill="var(--brand-accent)" />
    </svg>
    <svg
      className="cad-brand-wordmark"
      viewBox={RIBBON_WORDMARK.viewBox}
      width={RIBBON_WORDMARK.width}
      height={RIBBON_WORDMARK.height}
      aria-hidden="true"
    >
      <path d={RIBBON_WORDMARK.path} fill="var(--brand-ink)" />
    </svg>
    <span className="cad-sr-only">Desk2D</span>
  </span>
));

Desk2DBrand.displayName = 'Desk2DBrand';
