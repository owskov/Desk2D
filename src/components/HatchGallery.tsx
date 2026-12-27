import React, { useMemo, useState } from 'react';
import { HATCH_PATTERNS, isMaterial, type HatchPatternName, type MaterialName } from '@geom/index';
import { buildHatchThumbnailSegments } from '../libs/ui/hatchPreview';
import { useUiI18n } from './UiLanguageContext';

export const HatchPatternSvg: React.FC<{
  pattern: HatchPatternName;
  width?: number;
  height?: number;
  angleDeg?: number;
  scale?: number;
}> = React.memo(({ pattern, width = 64, height = 36, angleDeg = 0, scale = 1 }) => {
  const preview = useMemo(
    () => buildHatchThumbnailSegments(pattern, { width, height, angleDeg, scale }),
    [pattern, width, height, angleDeg, scale],
  );
  return (
    <svg
      viewBox={`0 0 ${preview.width} ${preview.height}`}
      className="hatch-thumb-svg"
      aria-hidden="true"
    >
      {preview.isSolid ? (
        <rect x={2} y={2} width={preview.width - 4} height={preview.height - 4} rx={2} fill="currentColor" fillOpacity={0.45} />
      ) : (
        preview.segments.map((seg, i) => (
          <line
            key={i}
            x1={seg.p1.x.toFixed(1)}
            y1={(preview.height - seg.p1.y).toFixed(1)}
            x2={seg.p2.x.toFixed(1)}
            y2={(preview.height - seg.p2.y).toFixed(1)}
            stroke="currentColor"
            strokeWidth={1.1}
            strokeLinecap="round"
          />
        ))
      )}
    </svg>
  );
});

export function usePatternLabel() {
  const { tr } = useUiI18n();
  const labels: Record<MaterialName, string> = {
    D2_WOOL: tr('Soft insulation (mineral wool)'),
    D2_RIGID: tr('Rigid insulation'),
    D2_END: tr('End grain'),
    D2_GRAIN: tr('Wood along the grain'),
    D2_PLY: tr('Plywood / board'),
    D2_GYPSUM: tr('Gypsum board'),
    D2_PLASTER: tr('Plaster / mortar'),
    D2_SAND: tr('Sand / gravel'),
    D2_EARTH: tr('Earth'),
    D2_STEEL: tr('Steel section'),
    D2_TILE: tr('Tiles'),
  };
  return (name: HatchPatternName) => isMaterial(name) ? labels[name] : name;
}

export function HatchGallery({ value, onChange }: {
  value?: HatchPatternName;
  onChange: (p: HatchPatternName) => void;
}) {
  const { tr } = useUiI18n();
  const label = usePatternLabel();
  const [query, setQuery] = useState('');
  const match = query.trim().toLowerCase();
  const found = HATCH_PATTERNS.filter(p => {
    const aliases = p === 'AR-BRICK' ? tr('Bricks') + ' ' + tr('Brickwork') : p === 'D2_END' ? tr('Timber stud') : '';
    return (label(p) + ' ' + p + ' ' + aliases).toLowerCase().includes(match);
  });
  return (
    <div className="hatch-gallery" data-testid="hatch-pattern-grid">
      <input type="search" aria-label={tr('Search patterns')} placeholder={tr('Search patterns')}
        value={query} onChange={e => setQuery(e.target.value)} />
      <div className="hatch-options" key={match}>
        {[true, false].map(material => {
          const patterns = found.filter(p => (isMaterial(p) || p === 'AR-BRICK') === material);
          if (!patterns.length) return null;
          const title = material ? tr('Building materials') : tr('Pattern');
          return (
            <section key={title} aria-label={title}>
              <strong>{title}</strong>
              <div className="hatch-grid">
                {patterns.map(p => (
                  <button type="button" key={p} title={label(p)} aria-pressed={p === value}
                    data-hatch-pattern={p} className={p === value ? 'hatch-tile active' : 'hatch-tile'}
                    onClick={() => onChange(p)}>
                    <HatchPatternSvg pattern={p} />
                    <span className="hatch-tile-label">{p === 'AR-BRICK' ? tr('Bricks') + ' · ' : ''}{label(p)}</span>
                  </button>
                ))}
              </div>
            </section>
          );
        })}
        {!found.length && <p role="status">{tr('No matching patterns')}</p>}
      </div>
    </div>
  );
}
