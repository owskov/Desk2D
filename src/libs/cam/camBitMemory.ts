import { parseCommandNumber, type CadDocument, type CadUnit } from '@core/index';
import { CAM_TOOL_LIBRARY, type CamToolPreset, type KerfToolpathPlan } from './camOps';

const UNIT_TO_MM: Record<CadUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

export interface RememberedCamBit {
  /** Router bit diameter in millimetres (canonical physical size across all drawing units). */
  diameterMm: number;
  /** Unit the user entered the diameter in (so inch inputs stay clean in inch UI). */
  preferredUnit: 'mm' | 'in';
  /** Drawing units active when this bit was chosen (prevents metric memory overriding a new inch drawing). */
  docUnits: CadUnit;
  /** Monotonic counter so Studio knows whether DOGBONE/KERFCOMP updated the bit after Studio last closed. */
  seq: number;
}

let rememberedBit: RememberedCamBit | null = null;
let bitSeq = 0;

/** Remember the user's chosen router bit diameter across DOGBONE, KERFCOMP, and CNC / CAM Studio. */
export function rememberCamBitDiameter(
  diaInDocUnits: number,
  docUnits: CadUnit,
  explicitUnit?: 'mm' | 'in',
): RememberedCamBit | null {
  if (!Number.isFinite(diaInDocUnits) || !(diaInDocUnits > 0)) return null;
  const diameterMm = Number((diaInDocUnits * (UNIT_TO_MM[docUnits] ?? 1)).toPrecision(6));
  if (!Number.isFinite(diameterMm) || !(diameterMm > 0)) return null;
  const preferredUnit: 'mm' | 'in' = explicitUnit ?? (docUnits === 'in' || docUnits === 'ft' ? 'in' : 'mm');
  rememberedBit = { diameterMm, preferredUnit, docUnits, seq: ++bitSeq };
  return rememberedBit;
}

/** Remember a router bit diameter directly in millimetres (used by Studio's bit selector / custom bit field). */
export function rememberCamBitMm(
  diameterMm: number,
  preferredUnit: 'mm' | 'in',
  docUnits: CadUnit = preferredUnit,
): RememberedCamBit | null {
  if (!Number.isFinite(diameterMm) || !(diameterMm > 0)) return null;
  rememberedBit = { diameterMm: Number(diameterMm.toPrecision(6)), preferredUnit, docUnits, seq: ++bitSeq };
  return rememberedBit;
}

export function getRememberedCamBit(): RememberedCamBit | null {
  return rememberedBit;
}

export function clearRememberedCamBit(): void {
  rememberedBit = null;
}

/** Convert a bit diameter in mm to document units, cleanly rounded to 4 significant digits. */
export function bitMmToDocUnits(diameterMm: number, docUnits: CadUnit): number {
  return Number((diameterMm / (UNIT_TO_MM[docUnits] ?? 1)).toPrecision(4));
}

/**
 * Parse a router bit diameter typed by the user in DOGBONE or KERFCOMP:
 * supports plain numbers (`4`, `6.35`, and `6,35` when comma-as-decimal is active),
 * fractions (`1/4`, `3/16`), and optional unit suffixes (`4 mm`, `4mm`, `0.25 in`, `1/4"`, `3/16 in`).
 * Plain numbers without unit suffix or fraction always go through `parseCommandNumber` so Desk2D's
 * comma-on-the-command-line setting (`komma-forvalg-tal-01`) is respected consistently.
 */
export function parseCamBitDiameter(
  raw: string,
  docUnits: CadUnit,
): { diaDoc: number; diaMm: number; explicitUnit: 'mm' | 'in' | null } | null {
  const s = raw.trim();
  if (!s) return null;

  // Check explicit unit suffix or fraction: e.g. `3/16"`, `1/4 in`, `4 mm`, `4mm`, `0.25in`, `6,35 mm`
  const m = /^((?:\d+\s+)?\d+\/\d+|\d+(?:[.,]\d+)?|\.\d+)\s*(mm|cm|m|in|inch|inches|"|ft)?$/i.exec(s);
  if (m) {
    const numStr = m[1].trim();
    const unitRaw = (m[2] ?? '').toLowerCase();
    const frac = /^(?:(\d+)\s+)?(\d+)\/(\d+)$/.exec(numStr);
    // Plain number (no fraction and no explicit unit): delegate to parseCommandNumber so
    // separator mode refuses comma-pairs (e.g. "6,5") and decimal mode accepts them!
    if (!frac && !unitRaw) {
      const parsed = parseCommandNumber(s);
      if (parsed === null || !Number.isFinite(parsed) || !(parsed > 0)) return null;
      return { diaDoc: parsed, diaMm: parsed * (UNIT_TO_MM[docUnits] ?? 1), explicitUnit: null };
    }
    let val: number | null;
    if (frac) {
      const den = Number(frac[3]);
      if (!(den > 0)) return null;
      val = Number(frac[1] ?? 0) + Number(frac[2]) / den;
    } else {
      val = parseCommandNumber(numStr);
    }
    if (val === null || !Number.isFinite(val) || !(val > 0)) return null;

    if (unitRaw) {
      const explicitUnit: 'mm' | 'in' | null =
        unitRaw === '"' || unitRaw === 'in' || unitRaw === 'inch' || unitRaw === 'inches'
          ? 'in'
          : unitRaw === 'mm'
            ? 'mm'
            : null;
      const fromMm =
        unitRaw === '"' || unitRaw === 'in' || unitRaw === 'inch' || unitRaw === 'inches'
          ? 25.4
          : UNIT_TO_MM[unitRaw as CadUnit] ?? 1;
      const diaMm = val * fromMm;
      const diaDoc = diaMm / (UNIT_TO_MM[docUnits] ?? 1);
      return { diaDoc, diaMm, explicitUnit };
    }
    const diaMm = val * (UNIT_TO_MM[docUnits] ?? 1);
    return { diaDoc: val, diaMm, explicitUnit: null };
  }

  // Fallback to standard command-line number parser
  const parsed = parseCommandNumber(s);
  if (parsed === null || !Number.isFinite(parsed) || !(parsed > 0)) return null;
  return { diaDoc: parsed, diaMm: parsed * (UNIT_TO_MM[docUnits] ?? 1), explicitUnit: null };
}

/** Find a library end mill matching `diameterMm` within 0.005 mm, or null when a custom bit is needed. */
export function matchLibraryRouterTool(diameterMm: number, preferredUnit?: 'mm' | 'in'): CamToolPreset | null {
  const matches = CAM_TOOL_LIBRARY.filter(
    (t) => t.kind === 'endmill' && Math.abs(t.diameterMm - diameterMm) <= 0.005,
  );
  if (matches.length === 0) return null;
  if (preferredUnit === 'in') {
    const inch = matches.find((t) => /in$/.test(t.id));
    if (inch) return inch;
  }
  return matches[0];
}

/**
 * Build a controller-safe ASCII descriptor for a user-entered custom end mill diameter (`diameterMm`).
 * Tool number 9 is reserved for custom end mills (the built-in library uses T1..T8).
 */
export function makeCustomRouterTool(diameterMm: number, displayUnit: 'mm' | 'in' = 'mm'): CamToolPreset {
  const safeMm = Number.isFinite(diameterMm) && diameterMm > 0 ? diameterMm : 3;
  const labelDia =
    displayUnit === 'in'
      ? `${Number((safeMm / 25.4).toFixed(4))}in`
      : `${Number(safeMm.toFixed(3))}mm`;
  // Sensible conservative router starting defaults scaled to diameter (user can adjust any field)
  const stepDownMm = Number(Math.max(0.4, Math.min(4.0, safeMm * 0.5)).toFixed(2));
  const feedRateMmMin = Math.round(Math.max(350, Math.min(1800, 350 + safeMm * 175)));
  const plungeRateMmMin = Math.round(Math.max(120, Math.min(500, feedRateMmMin * 0.3)));
  const spindleRpm = safeMm <= 2 ? 20000 : safeMm <= 4 ? 16000 : 14000;
  return {
    id: 'custom',
    toolNumber: 9,
    name: `Custom ${labelDia} Endmill`,
    kind: 'endmill',
    diameterMm: safeMm,
    flutes: 2,
    spindleRpm,
    feedRateMmMin,
    plungeRateMmMin,
    stepDownMm,
  };
}

/**
 * Compute the next selection when Step 3 replaces `CAM_KERF` entities:
 * if the user's current selection contained any replaced `CAM_KERF` entity IDs (for example after running standalone
 * `KERFCOMP`, which selects the created `CAM_KERF` paths), map each deleted kerf ID to its source outline ID so
 * the selection NEVER empties to `0 outlines` and stays valid even after Ctrl+Z!
 * Returns `undefined` when none of the replaced IDs were selected.
 */
export function resolveSelectionAfterKerfReplace(
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  plan: KerfToolpathPlan,
): Set<string> | undefined {
  if (selectedIds.size === 0 || plan.replacedKerfIds.length === 0) return undefined;
  const replacedSet = new Set(plan.replacedKerfIds);
  let touched = false;
  for (const id of selectedIds) {
    if (replacedSet.has(id)) {
      touched = true;
      break;
    }
  }
  if (!touched) return undefined;

  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const next = new Set<string>();
  for (const id of selectedIds) {
    if (replacedSet.has(id)) {
      const k = byId.get(id)?.camKerf;
      if (k?.sourceIds && k.sourceIds.length > 0) {
        for (const sid of k.sourceIds) if (byId.has(sid)) next.add(sid);
      } else if (k?.sourceId && byId.has(k.sourceId)) {
        next.add(k.sourceId);
      }
    } else {
      next.add(id);
    }
  }
  return next;
}
