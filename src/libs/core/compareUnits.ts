/**
 * DWG Compare at real size (sammenlign-panel-01): the compared drawing in the open drawing's unit, converted the
 * way a paste between drawings converts (objects, blocks, text and dimension styles). A drawing that does not
 * declare its unit, or has the same unit, is compared as it is.
 */
import type { CadDocument, DrawingSettings } from './types';
import { clipboardUnitsOf, planPasteUnits, scalePayloadForUnits } from './pasteUnits';

// One converted drawing per drawing and target unit: the result panel checks by identity whether it is still the
// drawing it compared, so the same input must give the same object.
const cache = new WeakMap<CadDocument, Map<string, CadDocument>>();

/** `target` in the units of a drawing with `settings`, at real size (the same object while `target` is unchanged). */
export function compareDocInUnits(target: CadDocument, settings: DrawingSettings): CadDocument {
  const plan = planPasteUnits(clipboardUnitsOf(target.settings), settings);
  if (plan.kind !== 'scaled') return target;
  const key = `${settings.units}`;
  const hit = cache.get(target)?.get(key);
  if (hit) return hit;
  const scaled = scalePayloadForUnits({
    units: clipboardUnitsOf(target.settings),
    entities: target.entities,
    blocks: target.blocks,
    textStyles: target.textStyles ?? [],
    // The drawing's own default style goes along (last): a dimension without a named style is drawn with it, and
    // left in the old unit its text would be 25.4 times too big or small (and so would its change cloud).
    dimStyles: [...(target.dimStyles ?? []), target.dimStyle],
  }, plan.factor);
  const dimStyle = scaled.dimStyles[scaled.dimStyles.length - 1];
  const out: CadDocument = {
    ...target,
    entities: scaled.entities,
    blocks: scaled.blocks,
    ...(target.textStyles ? { textStyles: scaled.textStyles } : {}),
    ...(target.dimStyles ? { dimStyles: scaled.dimStyles.slice(0, -1) } : {}),
    ...(dimStyle ? { dimStyle } : {}),
    settings: { ...target.settings, units: settings.units },
  };
  const byUnit = cache.get(target) ?? new Map<string, CadDocument>();
  byUnit.set(key, out);
  cache.set(target, byUnit);
  return out;
}
