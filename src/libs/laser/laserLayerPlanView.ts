/**
 * What Laser Clean shows above its file list: which layers are cut, engraved, kept as bend lines or left out, for
 * one drawing or a whole batch (laser-lagnavne-01, K3). Pure, so it can be tested without the studio.
 */
import { LASER_BEND_LAYER, LASER_ENGRAVE_LAYER, laserFileLayerName, type LaserLayerChoice, type LaserLayerPlanRow, type LaserOutputOptions } from './laserCleanup';

/** The role buttons of a layer: the role it has now, or null for a bend-line layer (not one of the three). */
export type LaserLayerRoleView = LaserLayerChoice | 'remove' | null;

export interface LaserLayerPlanViewRow extends LaserLayerPlanRow {
  /** Files in the batch that use this layer. */
  files: number;
  role: LaserLayerRoleView;
}

export interface LaserLayerPlanView {
  rows: LaserLayerPlanViewRow[];
  /** Layer names per group, in name order. */
  cut: string[];
  engrave: string[];
  bend: string[];
  removed: string[];
  /** Layers cut only because nothing in their name said otherwise (keys). */
  unknown: string[];
  /** The saved file puts the cut layers on the output layer, while Apply to Drawing keeps their names. */
  merged: boolean;
  /** Engraving or bend layers whose name in the saved file is not the one Apply to Drawing uses. */
  renamed: Array<{ name: string; file: string }>;
}

export function laserLayerPlanView(
  plans: ReadonlyArray<readonly LaserLayerPlanRow[]>,
  out: LaserOutputOptions,
  removedKeys: ReadonlySet<string> = new Set(),
): LaserLayerPlanView {
  const byKey = new Map<string, LaserLayerPlanViewRow>();
  for (const plan of plans) {
    for (const r of plan) {
      const row = byKey.get(r.key);
      if (!row) {
        byKey.set(r.key, { ...r, files: 1, role: null });
        continue;
      }
      row.files += 1;
      row.cut += r.cut;
      row.engrave += r.engrave;
      row.bend += r.bend;
      row.removed += r.removed;
      if (r.plotBlocked) row.plotBlocked = (row.plotBlocked ?? 0) + r.plotBlocked;
      row.byName = row.byName && r.byName;
      row.choice ??= r.choice;
      row.fileLayer ??= r.fileLayer;
    }
  }
  const rows = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const r of rows) {
    if (r.plotBlocked && r.plotBlocked === r.removed && !r.cut && !r.engrave && !r.bend) continue;
    r.role = r.choice ?? (removedKeys.has(r.key) ? 'remove' : r.cut > 0 ? 'cut' : r.engrave > 0 ? 'engrave' : r.bend > 0 ? null : 'remove');
  }
  const outLayer = (out.layerName || 'CUT').toLowerCase();
  const renamed: LaserLayerPlanView['renamed'] = [];
  for (const r of rows) {
    if (r.engrave + r.bend === 0) continue;
    const name = r.fileLayer ?? r.name;
    const file = laserFileLayerName(name, out, r.engrave > 0 ? LASER_ENGRAVE_LAYER : LASER_BEND_LAYER);
    if (file !== name && !renamed.some((x) => x.name === name)) renamed.push({ name, file });
  }
  const cutRows = rows.filter((r) => r.cut > 0);
  return {
    rows,
    cut: cutRows.map((r) => r.name),
    engrave: rows.filter((r) => r.engrave > 0).map((r) => r.name),
    bend: rows.filter((r) => r.bend > 0).map((r) => r.name),
    removed: rows.filter((r) => r.cut + r.engrave + r.bend === 0 && r.removed > 0).map((r) => r.name),
    unknown: cutRows.filter((r) => !r.byName).map((r) => r.key),
    merged: cutRows.some((r) => r.name.toLowerCase() !== outLayer),
    renamed,
  };
}
