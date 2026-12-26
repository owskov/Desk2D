import React from 'react';
import type { GcodeSimulationResult } from '@cam/camOps';

/** The simulator and the static overview read the same emitted moves, including rounded arcs and Z lifts. */
export function CamMarkers({ sim, span, step = sim.segments.length }: {
  sim: GcodeSimulationResult; span: number; step?: number;
}) {
  const scale = span / 210;
  const seen = new Set<number>();
  const markers: React.ReactNode[] = [];
  for (let i = 0; i < Math.min(step, sim.segments.length); i++) {
    const s = sim.segments[i];
    if (s.tab) markers.push(<line key={i} data-tab="" x1={s.from.x} y1={-s.from.y} x2={s.to.x} y2={-s.to.y}
      stroke="var(--green)" strokeWidth={scale * 4} />);
    if (s.path && s.kind === 'cut' && !seen.has(s.path)) {
      seen.add(s.path);
      const nearZero = Math.hypot(s.from.x, s.from.y) < 14 * scale;
      const labelX = s.from.x + (nearZero ? -14 : 14) * scale;
      const labelY = -s.from.y + (nearZero ? 10 : -10) * scale;
      markers.push(<line key={'leader' + s.path} x1={s.from.x} y1={-s.from.y}
        x2={labelX} y2={labelY} stroke="var(--text-main)" strokeWidth={scale * 0.8} />);
      markers.push(<g key={'p' + s.path} data-path={s.path} transform={`translate(${labelX} ${labelY}) scale(${scale})`}>
        <circle r={7} fill="var(--text-main)" />
        <text fill="var(--bg-panel)" fontSize={10} fontWeight={700} textAnchor="middle" y={3.5}>{s.path}</text>
      </g>);
    }
  }
  return <g pointerEvents="none">
    {markers}
    <g data-testid="cam-axes" transform={`scale(${scale})`} fontSize={10} fontWeight={700}>
      <path d="M0 0H24m-4 -3l4 3 -4 3" fill="none" stroke="#ef6464" strokeWidth={2} />
      <path d="M0 0V-24m-3 4l3 -4 3 4" fill="none" stroke="var(--green)" strokeWidth={2} />
      <text x="26" y="3" fill="var(--text-main)">X</text>
      <text x="-3" y="-26" fill="var(--text-main)">Y</text>
      <circle r="3" fill="var(--bg-panel)" stroke="var(--text-main)" strokeWidth={1.5} />
    </g>
  </g>;
}

export function CamOverview({ sim }: { sim: GcodeSimulationResult }) {
  const b = sim.bbox;
  const w = Math.max(0.01, b.maxX-b.minX);
  const h = Math.max(0.01, b.maxY-b.minY);
  const span = Math.max(w/1.6, h) * 1.5;
  const paths = sim.segments.filter(s => s.kind === 'cut').map(s =>
    `M${s.from.x} ${-s.from.y}L${s.to.x} ${-s.to.y}`).join('');
  const drills = sim.segments.filter(s => s.kind === 'drill');
  return <svg data-testid="cam-overview" width="100%" height={180}
    viewBox={`${b.minX - (span*1.6-w)/2} ${-b.maxY - (span-h)/2} ${span*1.6} ${span}`}>
    <path d={paths} fill="none" stroke="var(--accent)" strokeWidth={span / 160} />
    {drills.map((s, i) => <circle key={i} cx={s.to.x} cy={-s.to.y} r={span / 100} fill="var(--green)" />)}
    <CamMarkers sim={sim} span={span} />
  </svg>;
}
