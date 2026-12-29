/**
 * Laser-Heal studio choices remembered on this computer (laser-heal-ux-01). Only the user's own settings are kept:
 * the plan (kerf, ticks, values) and the studio options, never a drawing's width, layer roles or sheet thickness
 * (the thickness belongs to the material and can come from the drawing's cut list). Anything
 * broken, old or out of range gives `null`, and the studio starts from the defaults.
 */
import { getAiLaserPreset, type AiLaserOptions } from './aiToLaser';
import {
  LASER_HEAL_KERF_MAX_MM,
  LASER_HEAL_KERF_MIN_MM,
  LASER_HEAL_RANGES,
  LASER_HEAL_RULE_IDS,
  type LaserHealPlan,
  type LaserHealRuleId,
} from './laserHeal';

export const LASER_HEAL_PREFS_KEY = 'desk2d.laserHeal.settings.v1';
const VERSION = 1;

type Check = (v: unknown) => boolean;
const bool: Check = (v) => typeof v === 'boolean';
const num = (min: number, max: number): Check => (v) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const oneOf = (...allowed: unknown[]): Check => (v) => allowed.includes(v);

/** The options a user can set in the studio, each with what a valid stored value looks like. */
const OPTION_CHECKS: Partial<Record<keyof AiLaserOptions, Check>> = {
  preset: oneOf('auto', 'cut-only', 'exact-curves'),
  ignoreHiddenLayers: bool,
  ignoreTextAndAnnotations: bool,
  ignoreMarkLayers: bool,
  joinToleranceMm: num(0, 10),
  closeMicroGapMm: num(0, 10),
  openInsideAction: oneOf('score', 'engrave', 'expand-slot', 'keep-cut', 'ignore'),
  openOutsideAction: oneOf('keep-cut', 'score', 'ignore'),
  expandSlotWidthMm: num(0, 50),
  removeDuplicates: bool,
  removeMicroSegmentsMm: num(0, 10),
  repairSelfIntersections: bool,
  mergeOverlappingCuts: oneOf('off', 'same-layer', 'all-cut'),
  floatingIslands: oneOf('warn', 'bridge', 'to-score', 'to-engrave'),
  bridgeWidthMm: num(0.5, 15),
  bridgeCount: oneOf(1, 2),
  holdInnerIslands: bool,
  curveMode: oneOf('fit-arcs', 'exact'),
  curveToleranceMm: num(0.005, 0.25),
  minWebMm: num(0, 50),
  minFeatureMm: num(0, 50),
  insideFirstOrder: bool,
  outputFormat: oneOf('dxf-r12', 'dxf-r2000', 'svg'),
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function laserHealPrefsToJson(options: AiLaserOptions, plan: LaserHealPlan): string {
  const kept: Record<string, unknown> = {};
  for (const key of Object.keys(OPTION_CHECKS) as Array<keyof AiLaserOptions>) if (options[key] !== undefined) kept[key] = options[key];
  return JSON.stringify({ v: VERSION, options: kept, plan: { kerfMm: plan.kerfMm, on: plan.on, values: plan.values, edited: plan.edited } });
}

function planFrom(raw: unknown): LaserHealPlan | null {
  if (!isObj(raw) || !num(LASER_HEAL_KERF_MIN_MM, LASER_HEAL_KERF_MAX_MM)(raw.kerfMm)) return null;
  const { on, values, edited } = raw;
  if (!isObj(on) || !isObj(values) || (edited !== undefined && !isObj(edited))) return null;
  const outOn = {} as Record<LaserHealRuleId, boolean>;
  const outValues = {} as Record<LaserHealRuleId, number>;
  const outEdited: Partial<Record<LaserHealRuleId, true>> = {};
  for (const id of LASER_HEAL_RULE_IDS) {
    const range = LASER_HEAL_RANGES[id];
    if (!bool(on[id])) return null;
    if (range ? !num(range.min, range.max)(values[id]) : !num(-Infinity, Infinity)(values[id])) return null;
    outOn[id] = on[id] as boolean;
    outValues[id] = values[id] as number;
  }
  for (const [id, v] of Object.entries(edited ?? {})) {
    if (!(LASER_HEAL_RULE_IDS as readonly string[]).includes(id) || v !== true) return null;
    outEdited[id as LaserHealRuleId] = true;
  }
  return { kerfMm: raw.kerfMm as number, on: outOn, values: outValues, edited: outEdited };
}

/** Stored choices, or `null` (use the defaults) when nothing valid is stored. */
export function laserHealPrefsFromJson(raw: string | null | undefined): { options: AiLaserOptions; plan: LaserHealPlan } | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(data) || data.v !== VERSION || !isObj(data.options)) return null;
  const plan = planFrom(data.plan);
  if (!plan) return null;
  const options = getAiLaserPreset('auto');
  for (const [key, value] of Object.entries(data.options)) {
    const check = OPTION_CHECKS[key as keyof AiLaserOptions];
    if (!check) continue; // a setting this version no longer has
    if (!check(value)) return null;
    (options as unknown as Record<string, unknown>)[key] = value;
  }
  return { options, plan };
}

export function loadLaserHealPrefs(): { options: AiLaserOptions; plan: LaserHealPlan } | null {
  try {
    return laserHealPrefsFromJson(window.localStorage.getItem(LASER_HEAL_PREFS_KEY));
  } catch {
    return null;
  }
}

export function saveLaserHealPrefs(options: AiLaserOptions, plan: LaserHealPlan): void {
  try {
    window.localStorage.setItem(LASER_HEAL_PREFS_KEY, laserHealPrefsToJson(options, plan));
  } catch {
    /* storage blocked: the choices are just not remembered */
  }
}

export function clearLaserHealPrefs(): void {
  try {
    window.localStorage.removeItem(LASER_HEAL_PREFS_KEY);
  } catch {
    /* nothing to clear */
  }
}
