import React, { useMemo } from 'react';
import { DEG2RAD } from '@geom/index';
import { BlockDefinition, computeBlockLocalBounds, LinetypeName } from '@core/index';

export interface SymbolSvgPreviewProps {
  block: BlockDefinition;
  /** CSS height in pixels. Defaults to 64. */
  height?: number;
  /** Optional live rotation preview in degrees (CCW in CAD coordinates). */
  rotationDeg?: number;
  /** Show subtle origin crosshair at block basePoint (0, 0). */
  showOrigin?: boolean;
  /** Optional extra CSS class name. */
  className?: string;
}

function getDashArray(linetype: LinetypeName | undefined, strokeW: number): string | undefined {
  if (!linetype) return undefined;
  if (linetype === 'DASHED' || linetype === 'DASHED2' || linetype === 'HIDDEN') {
    return `${(strokeW * 3.2).toFixed(2)} ${(strokeW * 2.1).toFixed(2)}`;
  }
  if (linetype === 'CENTER' || linetype === 'CENTER2' || linetype === 'DASHDOT' || linetype === 'PHANTOM' || linetype === 'BORDER' || linetype === 'DIVIDE') {
    return `${(strokeW * 5).toFixed(2)} ${(strokeW * 1.8).toFixed(2)} ${(strokeW * 1.4).toFixed(2)} ${(strokeW * 1.8).toFixed(2)}`;
  }
  if (linetype === 'DOT') {
    return `${(strokeW * 1.2).toFixed(2)} ${(strokeW * 2.0).toFixed(2)}`;
  }
  return undefined;
}

/**
 * Shared vector SVG preview for any built-in or custom 2D CAD symbol block.
 * Accurately renders lines, circles, arcs, ellipses, polylines, splines, text,
 * attribute definitions, dashed/center linetypes, and live rotation.
 */
export const SymbolSvgPreview: React.FC<SymbolSvgPreviewProps> = ({
  block,
  height = 64,
  rotationDeg = 0,
  showOrigin = false,
  className,
}) => {
  const bx = block.basePoint?.x ?? 0;
  const by = block.basePoint?.y ?? 0;
  const rotRad = (Number.isFinite(rotationDeg) ? rotationDeg : 0) * DEG2RAD;

  const { viewBox, strokeW, span } = useMemo(() => {
    const bounds = computeBlockLocalBounds(block, rotRad, 1);
    const maxSpan = Math.max(bounds.width, bounds.height, 1);
    const pad = maxSpan * 0.16;
    const svgMinX = bounds.minX - pad;
    const svgMinY = -bounds.maxY - pad;
    const svgW = bounds.width + pad * 2;
    const svgH = bounds.height + pad * 2;
    return {
      viewBox: `${svgMinX.toFixed(2)} ${svgMinY.toFixed(2)} ${svgW.toFixed(2)} ${svgH.toFixed(2)}`,
      strokeW: block.units === 'm' ? maxSpan * .018 : Math.max(0.15, maxSpan * 0.022),
      span: maxSpan,
    };
  }, [block, rotRad]);

  const originSize = span * 0.08;

  return (
    <svg
      viewBox={viewBox}
      className={className ? `symbol-svg-preview ${className}` : 'symbol-svg-preview'}
      style={{ height }}
      aria-hidden="true"
    >
      {showOrigin && (
        <g className="symbol-preview-origin" strokeWidth={strokeW * 0.65}>
          <line x1={-originSize} y1={0} x2={originSize} y2={0} />
          <line x1={0} y1={-originSize} x2={0} y2={originSize} />
          <circle cx={0} cy={0} r={originSize * 0.32} fill="none" />
        </g>
      )}
      <g
        transform={`rotate(${(-rotationDeg).toFixed(3)}) translate(${(-bx).toFixed(3)} ${by.toFixed(3)})`}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {block.entities.map((e, idx) => {
          const dash = getDashArray(e.linetype, strokeW);
          if (e.type === 'line') {
            return (
              <line
                key={idx}
                x1={e.p1.x}
                y1={-e.p1.y}
                x2={e.p2.x}
                y2={-e.p2.y}
                stroke="currentColor"
                strokeWidth={strokeW}
                strokeDasharray={dash}
              />
            );
          }
          if (e.type === 'circle') {
            return (
              <circle
                key={idx}
                cx={e.center.x}
                cy={-e.center.y}
                r={e.radius}
                stroke="currentColor"
                strokeWidth={strokeW}
                strokeDasharray={dash}
                fill="none"
              />
            );
          }
          if (e.type === 'arc') {
            let sweep = e.endAngle - e.startAngle;
            while (sweep < 0) sweep += Math.PI * 2;
            if (sweep >= Math.PI * 2 - 1e-4) {
              return (
                <circle
                  key={idx}
                  cx={e.center.x}
                  cy={-e.center.y}
                  r={e.radius}
                  stroke="currentColor"
                  strokeWidth={strokeW}
                  strokeDasharray={dash}
                  fill="none"
                />
              );
            }
            const sx = e.center.x + e.radius * Math.cos(e.startAngle);
            const sy = -(e.center.y + e.radius * Math.sin(e.startAngle));
            const ex = e.center.x + e.radius * Math.cos(e.endAngle);
            const ey = -(e.center.y + e.radius * Math.sin(e.endAngle));
            const large = sweep > Math.PI ? 1 : 0;
            return (
              <path
                key={idx}
                d={`M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${e.radius.toFixed(2)} ${e.radius.toFixed(2)} 0 ${large} 0 ${ex.toFixed(2)} ${ey.toFixed(2)}`}
                stroke="currentColor"
                strokeWidth={strokeW}
                strokeDasharray={dash}
                fill="none"
              />
            );
          }
          if (e.type === 'ellipse') {
            const rotDegE = -((e.rotation || 0) * 180) / Math.PI;
            const a0 = e.startAngle ?? 0;
            const a1 = e.endAngle ?? Math.PI * 2;
            let sweep = a1 - a0;
            if (sweep <= 0) sweep += Math.PI * 2;
            if (sweep >= Math.PI * 2 - 1e-4) {
              return (
                <ellipse
                  key={idx}
                  cx={e.center.x}
                  cy={-e.center.y}
                  rx={e.rx}
                  ry={e.ry}
                  transform={rotDegE !== 0 ? `rotate(${rotDegE.toFixed(2)} ${e.center.x.toFixed(2)} ${(-e.center.y).toFixed(2)})` : undefined}
                  stroke="currentColor"
                  strokeWidth={strokeW}
                  strokeDasharray={dash}
                  fill="none"
                />
              );
            }
            const erCos = Math.cos(e.rotation || 0);
            const erSin = Math.sin(e.rotation || 0);
            const sample = (t: number) => {
              const lx = e.rx * Math.cos(t);
              const ly = e.ry * Math.sin(t);
              return {
                x: e.center.x + lx * erCos - ly * erSin,
                y: -(e.center.y + lx * erSin + ly * erCos),
              };
            };
            const p0 = sample(a0);
            const p1 = sample(a1);
            const large = sweep > Math.PI ? 1 : 0;
            return (
              <path
                key={idx}
                d={`M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${e.rx.toFixed(2)} ${e.ry.toFixed(2)} ${rotDegE.toFixed(2)} ${large} 0 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`}
                stroke="currentColor"
                strokeWidth={strokeW}
                strokeDasharray={dash}
                fill="none"
              />
            );
          }
          if (e.type === 'polyline' && e.vertices.length >= 2) {
            const pts = e.vertices.map((v) => `${v.x.toFixed(2)},${(-v.y).toFixed(2)}`).join(' ');
            return e.closed ? (
              <polygon
                key={idx}
                points={pts}
                stroke="currentColor"
                strokeWidth={strokeW}
                strokeDasharray={dash}
                className="symbol-preview-poly-fill"
              />
            ) : (
              <polyline
                key={idx}
                points={pts}
                stroke="currentColor"
                strokeWidth={strokeW}
                strokeDasharray={dash}
                fill="none"
              />
            );
          }
          if (e.type === 'spline' && e.points.length >= 2) {
            const d = e.points
              .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${(-p.y).toFixed(2)}`)
              .join(' ');
            return (
              <path
                key={idx}
                d={d}
                stroke="currentColor"
                strokeWidth={strokeW}
                strokeDasharray={dash}
                fill="none"
              />
            );
          }
          if (e.type === 'text' || e.type === 'mtext') {
            const align = e.type === 'text' ? e.align : 'left';
            const anchor =
              align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle';
            const tRot = e.rotation ? -((e.rotation * 180) / Math.PI) : 0;
            return (
              <text
                key={idx}
                x={e.position.x}
                y={-e.position.y}
                fontSize={Math.max(strokeW * 3.5, e.height)}
                className="symbol-preview-text"
                textAnchor={anchor}
                dominantBaseline="central"
                transform={
                  tRot !== 0
                    ? `rotate(${tRot.toFixed(2)} ${e.position.x.toFixed(2)} ${(-e.position.y).toFixed(2)})`
                    : undefined
                }
              >
                {e.text}
              </text>
            );
          }
          if (e.type === 'point') {
            return (
              <circle
                key={idx}
                cx={e.position.x}
                cy={-e.position.y}
                r={strokeW * 1.4}
                fill="currentColor"
              />
            );
          }
          return null;
        })}
        {block.attDefs &&
          block.attDefs
            .filter((att) => !att.invisible)
            .map((att, idx) => {
              const anchor =
                att.align === 'left' ? 'start' : att.align === 'right' ? 'end' : 'middle';
              return (
                <text
                  key={`att_${idx}`}
                  x={att.position.x}
                  y={-att.position.y}
                  fontSize={Math.max(strokeW * 3, att.height)}
                  className="symbol-preview-attr"
                  textAnchor={anchor}
                  dominantBaseline="central"
                >
                  {att.defaultValue || att.tag}
                </text>
              );
            })}
      </g>
    </svg>
  );
};
