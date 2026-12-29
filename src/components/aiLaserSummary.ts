/** Command-line summary after AI → Laser "Apply to Drawing" (pure, so it can be tested without the dialog). */
import type { AiLaserStats } from '../libs/laser/aiToLaser';

export function plural(n: number, enOne: string, enMany: string, daOne: string, daMany: string, da: boolean): string {
  if (da) return `${n} ${n === 1 ? daOne : daMany}`;
  return `${n} ${n === 1 ? enOne : enMany}`;
}

export function aiLaserApplySummary(s: AiLaserStats, da: boolean): string {
  // Never report a stencil as done while islands are still loose (the warning is gone once the dialog closes).
  const n = s.floatingIslandsAfter;
  const loose =
    n > 0
      ? da
        ? ` ⚠ ${plural(n, '', '', 'løs indre ø holdes', 'løse indre øer holdes', true)} ikke og falder ud ved skæring.`
        : ` ⚠ ${plural(n, 'floating inner island is', 'floating inner islands are', '', '', false)} not held and will drop out when cut.`
      : '';
  return da
    ? `Laser Studio: Klargjorde ${plural(s.cutCount, 'skærekontur', 'skærekonturer', 'skærekontur', 'skærekonturer', true)}, ${plural(s.scoreCount, 'ridsebane', 'ridsebaner', 'ridsebane', 'ridsebaner', true)} og ${plural(s.engraveCount, 'graveringsbane', 'graveringsbaner', 'graveringsbane', 'graveringsbaner', true)} (${plural(s.islandsBridged, 'bridged island', 'bridged islands', 'brobygget ø', 'brobyggede øer', true)}, ${plural(s.arcsFitted, 'arc fitted', 'arcs fitted', 'bue tilpasset', 'buer tilpasset', true)}).${loose} Fortryd med Ctrl+Z.`
    : `AILASER: Prepared ${plural(s.cutCount, 'cut contour', 'cut contours', 'skærekontur', 'skærekonturer', false)}, ${plural(s.scoreCount, 'score path', 'score paths', 'ridsebane', 'ridsebaner', false)}, and ${plural(s.engraveCount, 'engrave path', 'engrave paths', 'graveringsbane', 'graveringsbaner', false)} (${plural(s.islandsBridged, 'bridged island', 'bridged islands', 'brobygget ø', 'brobyggede øer', false)}, ${plural(s.arcsFitted, 'arc fitted', 'arcs fitted', 'bue tilpasset', 'buer tilpasset', false)}).${loose} Undo with Ctrl+Z.`;
}
