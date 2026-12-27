/**
 * Laser-Heal (F-002) — the kerf-based action plan shown in Illustrator → Laser Studio (AILASER).
 *
 * The plan is pure data: per rule an on/off tick and "Your value" (mm), with a recommendation derived from the
 * kerf (laser beam width). {@link applyLaserHealPlan} turns it into engine options for `prepareAiForLaser`;
 * {@link laserHealFindings} reads the per-rule findings back from a result. Analysis never changes the drawing:
 * only "Apply" (Udfør) commits the result, as one Undo step.
 *
 * Four rules map onto existing engine stages (gaps, duplicates/overlaps, smoothing, stencil bridges); four are
 * Laser-Heal stages in the engine (dust, micro-holes, notches/sharp corners, thin slits → SCORE).
 */
import type { AiLaserChangeKind, AiLaserChangeSub, AiLaserOptions, AiLaserResult } from './aiToLaser';
import { LASER_HEAL_SHARP_CORNER_DEG, LASER_JOIN_CONTACT_MM } from './laserHealGeometry';

export const LASER_HEAL_RULE_IDS = ['dust', 'gaps', 'microHoles', 'duplicates', 'corners', 'smooth', 'slits', 'bridges'] as const;
export type LaserHealRuleId = (typeof LASER_HEAL_RULE_IDS)[number];

export const LASER_HEAL_KERF_DEFAULT_MM = 0.15;
export const LASER_HEAL_KERF_MIN_MM = 0.05;
export const LASER_HEAL_KERF_MAX_MM = 0.5;

export interface LaserHealPlan {
  kerfMm: number;
  on: Record<LaserHealRuleId, boolean>;
  /** "Your value" per rule in mm (`duplicates` has no value and keeps 0). */
  values: Record<LaserHealRuleId, number>;
  /** Rules whose value the user typed: they no longer follow the kerf recommendation. */
  edited: Partial<Record<LaserHealRuleId, true>>;
}

export interface LaserHealRange {
  min: number;
  max: number;
  step: number;
}

/** Valid range of "Your value" per rule (null = the rule has no value). */
export const LASER_HEAL_RANGES: Record<LaserHealRuleId, LaserHealRange | null> = {
  dust: { min: 0.01, max: 5, step: 0.05 },
  gaps: { min: 0.01, max: 5, step: 0.05 },
  microHoles: { min: 0.05, max: 10, step: 0.05 },
  duplicates: null,
  corners: { min: 0.01, max: 2, step: 0.05 },
  smooth: { min: 0.005, max: 0.25, step: 0.005 },
  slits: { min: 0.05, max: 3, step: 0.05 },
  bridges: { min: 0.5, max: 15, step: 0.25 },
};

const roundTo = (v: number, step: number): number => {
  const r = Math.round(v / step) * step;
  // Kill float noise (0.30000000000000004 → 0.3).
  return Math.round(r * 1e6) / 1e6;
};
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function clampLaserHealKerf(kerfMm: number): number {
  if (!Number.isFinite(kerfMm)) return LASER_HEAL_KERF_DEFAULT_MM;
  return roundTo(clamp(kerfMm, LASER_HEAL_KERF_MIN_MM, LASER_HEAL_KERF_MAX_MM), 0.005);
}

/**
 * Kerf-based recommendations (mm). At the default kerf (0.15 mm) the four engine-mapped rules equal the AILASER
 * "Auto" preset (gap 0.5, smoothing 0.03, bridge 2.0), so the studio keeps its tested defaults.
 * - dust: a group smaller than 2 × kerf burns as a dot
 * - gaps: an end gap up to ~3.3 × kerf is a drawing error, not design intent
 * - micro-holes: a hole smaller than 3 × kerf cannot be cut cleanly (it burns out)
 * - notches: an excursion up to 2 × kerf is below what the beam can resolve
 * - smoothing: a fitting error of kerf / 5 stays far below the beam width
 * - slits: a slit narrower than 2 × kerf is cut as one line anyway
 * - bridges: at least 2 mm and ≥ 12 × kerf so the tab survives
 */
export function laserHealRecommended(kerfMm: number): Record<LaserHealRuleId, number> {
  const k = clampLaserHealKerf(kerfMm);
  return {
    dust: roundTo(Math.max(0.05, 2 * k), 0.05),
    gaps: roundTo(clamp((k * 10) / 3, 0.1, 5), 0.05),
    microHoles: roundTo(Math.max(0.1, 3 * k), 0.05),
    duplicates: 0,
    corners: roundTo(Math.max(0.05, 2 * k), 0.05),
    smooth: roundTo(clamp(k / 5, 0.01, 0.1), 0.005),
    slits: roundTo(Math.max(0.1, 2 * k), 0.05),
    bridges: roundTo(Math.max(2, 12 * k), 0.25),
  };
}

const allRules = <T>(fn: (id: LaserHealRuleId) => T): Record<LaserHealRuleId, T> =>
  Object.fromEntries(LASER_HEAL_RULE_IDS.map((id) => [id, fn(id)])) as Record<LaserHealRuleId, T>;

/** All rules on at the kerf recommendation. */
export function createLaserHealPlan(kerfMm = LASER_HEAL_KERF_DEFAULT_MM): LaserHealPlan {
  const kerf = clampLaserHealKerf(kerfMm);
  return { kerfMm: kerf, on: allRules(() => true), values: laserHealRecommended(kerf), edited: {} };
}

/** New kerf: every value the user did not type follows the new recommendation. */
export function setLaserHealKerf(plan: LaserHealPlan, kerfMm: number): LaserHealPlan {
  const kerf = clampLaserHealKerf(kerfMm);
  const rec = laserHealRecommended(kerf);
  return { ...plan, kerfMm: kerf, values: allRules((id) => (plan.edited[id] ? plan.values[id] : rec[id])) };
}

/** Typed value (clamped to the rule's range). Returns the plan unchanged for an invalid number. */
export function setLaserHealValue(plan: LaserHealPlan, id: LaserHealRuleId, value: number): LaserHealPlan {
  const range = LASER_HEAL_RANGES[id];
  if (!range || !Number.isFinite(value)) return plan;
  const v = roundTo(clamp(value, range.min, range.max), 1e-3);
  const rec = laserHealRecommended(plan.kerfMm)[id];
  const edited = { ...plan.edited };
  if (Math.abs(v - rec) < 1e-9) delete edited[id];
  else edited[id] = true;
  return { ...plan, values: { ...plan.values, [id]: v }, edited };
}

export function setLaserHealRuleOn(plan: LaserHealPlan, id: LaserHealRuleId, on: boolean): LaserHealPlan {
  return { ...plan, on: { ...plan.on, [id]: on } };
}

/** All values back to the kerf recommendation (ticks are kept). */
export function resetLaserHealValues(plan: LaserHealPlan): LaserHealPlan {
  return { ...plan, values: laserHealRecommended(plan.kerfMm), edited: {} };
}

export function isLaserHealAllOn(plan: LaserHealPlan): boolean {
  return LASER_HEAL_RULE_IDS.every((id) => plan.on[id]);
}

/**
 * Engine options for a plan. `allOn` = the analysis run: every rule on at "Your value", so findings are counted
 * even for rules that are ticked off. Fields that no rule owns (layers, open-path routing, format, …) come from
 * `base` unchanged.
 */
export function applyLaserHealPlan(base: AiLaserOptions, plan: LaserHealPlan, allOn = false): AiLaserOptions {
  const on = (id: LaserHealRuleId) => allOn || plan.on[id];
  const v = plan.values;
  return {
    ...base,
    laserHeal: true,
    healDustMm: on('dust') ? v.dust : 0,
    closeMicroGapMm: on('gaps') ? v.gaps : 0,
    // Loose ends join within the usual distance, never beyond the rule's value; with the rule off only when they touch.
    joinGapMm: on('gaps') ? Math.min(base.joinToleranceMm, v.gaps) : LASER_JOIN_CONTACT_MM,
    healMicroHoleMm: on('microHoles') ? v.microHoles : 0,
    removeDuplicates: on('duplicates'),
    mergeOverlappingCuts: on('duplicates') ? (base.mergeOverlappingCuts === 'off' ? 'all-cut' : base.mergeOverlappingCuts) : 'off',
    healNotchMm: on('corners') ? v.corners : 0,
    healCornerFlatMm: on('corners') ? plan.kerfMm : 0,
    curveMode: on('smooth') ? 'fit-arcs' : 'exact',
    curveToleranceMm: on('smooth') ? v.smooth : base.curveToleranceMm,
    healThinSlitMm: on('slits') ? v.slits : 0,
    floatingIslands: on('bridges') ? 'bridge' : base.floatingIslands === 'bridge' ? 'warn' : base.floatingIslands,
    bridgeWidthMm: on('bridges') ? v.bridges : base.bridgeWidthMm,
  };
}

/**
 * The plan that matches engine options (used when the user picks a preset): ticks follow the preset, and the
 * preset's values for the engine-mapped rules become "Your value" when they differ from the recommendation.
 * Laser-Heal-only rules keep their current tick and value.
 */
export function syncLaserHealPlanToOptions(plan: LaserHealPlan, opts: AiLaserOptions): LaserHealPlan {
  let next: LaserHealPlan = {
    ...plan,
    on: {
      ...plan.on,
      gaps: opts.closeMicroGapMm > 0,
      duplicates: opts.removeDuplicates && opts.mergeOverlappingCuts !== 'off',
      smooth: opts.curveMode === 'fit-arcs',
      bridges: opts.floatingIslands === 'bridge',
    },
  };
  if (opts.closeMicroGapMm > 0) next = setLaserHealValue(next, 'gaps', opts.closeMicroGapMm);
  next = setLaserHealValue(next, 'smooth', opts.curveToleranceMm);
  next = setLaserHealValue(next, 'bridges', opts.bridgeWidthMm);
  return next;
}

/** Number of findings per rule in a result (what the rule fixes when it is on). */
export function laserHealFindings(res: AiLaserResult): Record<LaserHealRuleId, number> {
  const s = res.stats;
  return {
    dust: s.dustRemoved,
    // Near-closed paths closed at their gap, plus loose ends joined across a gap (user test bank-f-002-05 R1).
    gaps: s.microGapsClosed + s.gapsJoined,
    microHoles: s.microHolesRemoved,
    duplicates: s.duplicatesRemoved + s.mergedOverlapGroups,
    corners: s.notchesRemoved + s.cornersBlunted,
    smooth: res.stats.curvesSimplified,
    slits: s.slitsToScore,
    bridges: s.islandsBridged + s.islandsMovedToMark + s.floatingIslandsAfter,
  };
}

/**
 * What a result actually repaired per rule: like {@link laserHealFindings}, but islands that are still loose
 * (bridging failed) are not counted as repaired (council R1: "Laser-Heal: N repaired" over-counted).
 */
export function laserHealRepaired(res: AiLaserResult): Record<LaserHealRuleId, number> {
  return { ...laserHealFindings(res), bridges: res.stats.islandsBridged };
}

/** The "Show changes" spots that belong to a rule (to zoom from the plan). */
export const LASER_HEAL_RULE_SPOTS: Record<LaserHealRuleId, { kind: AiLaserChangeKind; subs: AiLaserChangeSub[] }[]> = {
  dust: [{ kind: 'removed', subs: ['dust'] }],
  gaps: [{ kind: 'closed', subs: ['gap', 'gap-join'] }],
  microHoles: [{ kind: 'removed', subs: ['micro-hole'] }],
  duplicates: [
    { kind: 'removed', subs: ['duplicate'] },
    { kind: 'repaired', subs: ['merge'] },
  ],
  corners: [{ kind: 'repaired', subs: ['notch', 'corner'] }],
  smooth: [{ kind: 'smoothed', subs: ['simplified'] }],
  slits: [{ kind: 'relayered', subs: ['slit'] }],
  bridges: [{ kind: 'bridge', subs: ['bridge'] }],
};

export { LASER_HEAL_SHARP_CORNER_DEG };
