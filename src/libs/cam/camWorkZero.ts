import { entityBBox, type CadDocument } from '@core/index';
import { isBBoxValid } from '@geom/index';
import { analyzeCamContours, type WorkZero, type GcodeSimulationResult } from './camOps';
import { checkCamExportSafety, cutExtent, type CamSheetExportEntry } from './nestSheetCut';

type Box = { minX: number; minY: number; maxX: number; maxY: number };
export type ZeroChoice = Exclude<WorkZero['name'], 'sheet'>;

export function workOrigin(box: Box, name: ZeroChoice): WorkZero {
  const { minX, minY, maxX, maxY } = box;
  switch (name) {
    case 'drawing': return { name, x: 0, y: 0 };
    case 'center': return { name, x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    default: return { name, x: name.endsWith('Left') ? minX : maxX, y: name.startsWith('bottom') ? minY : maxY };
  }
}

/** Measure originals, never the offset paths. Hole-only files retain the parent part's datum. */
export function measureWork(doc: CadDocument, ids: readonly string[], depths: ReadonlyMap<string, number>, bit: number, mmPerUnit: number) {
  const byId = new Map(doc.entities.map(e => [e.id, e]));
  const { contourById, contourByEntityId } = analyzeCamContours(doc);
  const loose: Array<{ id: string; box: Box }> = [];
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const id of ids) {
    const path = byId.get(id);
    const src = path?.camKerf?.sourceIds?.[0] ?? path?.camKerf?.sourceId ?? id;
    let c = contourById.get(src) ?? contourByEntityId.get(src);
    const source = c?.entity ?? byId.get(src) ?? path;
    if (!source) continue;
    let b = entityBBox(source, doc);
    if (!isBBoxValid(b)) continue;
    if ((depths.get(id) ?? c?.depth ?? 0) % 2 === 1) {
      // Advisory screening, not a physical guarantee. Use the smaller source dimension.
      if (Math.min(b.maxX - b.minX, b.maxY - b.minY) >= Math.max(4 * bit, 12 / mmPerUnit) - 1e-8) {
        loose.push({ id, box: b });
      }
      while (c?.parent) c = contourById.get(c.parent);
      if (c) b = entityBBox(c.entity, doc);
    }
    box.minX = Math.min(box.minX, b.minX);
    box.minY = Math.min(box.minY, b.minY);
    box.maxX = Math.max(box.maxX, b.maxX);
    box.maxY = Math.max(box.maxY, b.maxY);
  }
  return { box: isBBoxValid(box) ? box : null, loose };
}

/** Validate the moves from every file, regardless of which sheet is being previewed. */
export function checkProgramSheets(
  programs: readonly {
    job: Pick<CamSheetExportEntry, 'sheet' | 'origin' | 'size'>;
    sim: GcodeSimulationResult | null;
  }[],
  unitScale: number,
  cutterRadius: number,
  roundingTol: number,
) {
  return checkCamExportSafety(programs.map(({ job, sim }) => ({
    sheet: job.sheet, origin: job.origin, size: job.size,
    extent: sim ? cutExtent(sim.segments) : null,
    unitScale, cutterRadius, roundingTol,
  })));
}
