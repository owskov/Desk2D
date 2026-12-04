import { DEG2RAD, Point2D, pt, polarPoint, rotatePoint } from '@geom/index';
import {
  BlockDefinition,
  CadDocument,
  CadEntity,
  createId,
  InsertEntity,
  makeBaseProps,
} from '@core/index';

/**
 * GAP-14: Parametric ISO / DIN Standard Mechanical Parts & Involute Spur Gears (Pure TypeScript, zero deps).
 * Follows dimensional tables from ISO 4017 (DIN 933), ISO 4032 (DIN 934), ISO 7089 (DIN 125),
 * ISO 4762 (DIN 912), ISO 273 (clearance/counterbore holes), and DIN 867 / ISO 53 involute gears.
 */

export type MetricSize = 'M3' | 'M4' | 'M5' | 'M6' | 'M8' | 'M10' | 'M12' | 'M16' | 'M20' | 'M24';

export interface MetricFastenerSpec {
  size: MetricSize;
  d: number;      // Nominal thread diameter (mm)
  pitch: number;  // Coarse pitch (mm)
  s: number;      // Hex width across flats (ISO 4017/4032)
  k: number;      // Hex bolt head height (ISO 4017)
  m: number;      // Hex nut height (ISO 4032)
  shcsDk: number; // Socket head cap screw head dia (ISO 4762)
  shcsK: number;  // Socket head height (ISO 4762)
  shcsS: number;  // Internal hex socket across flats
  washerD1: number; // Washer inner dia (ISO 7089)
  washerD2: number; // Washer outer dia (ISO 7089)
  washerH: number;  // Washer thickness (ISO 7089)
  clearanceMedium: number; // ISO 273 medium clearance hole dia
  cboreDia: number;        // Counterbore dia for ISO 4762 SHCS
  cboreDepth: number;      // Counterbore depth
}

export const METRIC_FASTENER_TABLE: Record<MetricSize, MetricFastenerSpec> = {
  M3:  { size: 'M3',  d: 3,  pitch: 0.5,  s: 5.5, k: 2.0,  m: 2.4,  shcsDk: 5.5,  shcsK: 3,  shcsS: 2.5, washerD1: 3.2,  washerD2: 7,  washerH: 0.5, clearanceMedium: 3.4,  cboreDia: 6.5,  cboreDepth: 3.4 },
  M4:  { size: 'M4',  d: 4,  pitch: 0.7,  s: 7.0, k: 2.8,  m: 3.2,  shcsDk: 7.0,  shcsK: 4,  shcsS: 3.0, washerD1: 4.3,  washerD2: 9,  washerH: 0.8, clearanceMedium: 4.5,  cboreDia: 8.0,  cboreDepth: 4.4 },
  M5:  { size: 'M5',  d: 5,  pitch: 0.8,  s: 8.0, k: 3.5,  m: 4.7,  shcsDk: 8.5,  shcsK: 5,  shcsS: 4.0, washerD1: 5.3,  washerD2: 10, washerH: 1.0, clearanceMedium: 5.5,  cboreDia: 10.0, cboreDepth: 5.4 },
  M6:  { size: 'M6',  d: 6,  pitch: 1.0,  s: 10,  k: 4.0,  m: 5.2,  shcsDk: 10.0, shcsK: 6,  shcsS: 5.0, washerD1: 6.4,  washerD2: 12, washerH: 1.6, clearanceMedium: 6.6,  cboreDia: 11.0, cboreDepth: 6.4 },
  M8:  { size: 'M8',  d: 8,  pitch: 1.25, s: 13,  k: 5.3,  m: 6.8,  shcsDk: 13.0, shcsK: 8,  shcsS: 6.0, washerD1: 8.4,  washerD2: 16, washerH: 1.6, clearanceMedium: 9.0,  cboreDia: 15.0, cboreDepth: 8.6 },
  M10: { size: 'M10', d: 10, pitch: 1.5,  s: 16,  k: 6.4,  m: 8.4,  shcsDk: 16.0, shcsK: 10, shcsS: 8.0, washerD1: 10.5, washerD2: 20, washerH: 2.0, clearanceMedium: 11.0, cboreDia: 18.0, cboreDepth: 10.6 },
  M12: { size: 'M12', d: 12, pitch: 1.75, s: 18,  k: 7.5,  m: 10.8, shcsDk: 18.0, shcsK: 12, shcsS: 10,  washerD1: 13.0, washerD2: 24, washerH: 2.5, clearanceMedium: 13.5, cboreDia: 20.0, cboreDepth: 12.6 },
  M16: { size: 'M16', d: 16, pitch: 2.0,  s: 24,  k: 10.0, m: 14.8, shcsDk: 24.0, shcsK: 16, shcsS: 14,  washerD1: 17.0, washerD2: 30, washerH: 3.0, clearanceMedium: 17.5, cboreDia: 26.0, cboreDepth: 16.6 },
  M20: { size: 'M20', d: 20, pitch: 2.5,  s: 30,  k: 12.5, m: 18.0, shcsDk: 30.0, shcsK: 20, shcsS: 17,  washerD1: 21.0, washerD2: 37, washerH: 3.0, clearanceMedium: 22.0, cboreDia: 33.0, cboreDepth: 20.6 },
  M24: { size: 'M24', d: 24, pitch: 3.0,  s: 36,  k: 15.0, m: 21.5, shcsDk: 36.0, shcsK: 24, shcsS: 19,  washerD1: 25.0, washerD2: 44, washerH: 4.0, clearanceMedium: 26.0, cboreDia: 40.0, cboreDepth: 24.6 },
};

export type StandardPartKind =
  | 'iso4017-bolt'
  | 'iso4032-nut'
  | 'iso7089-washer'
  | 'iso4762-shcs'
  | 'iso273-hole'
  | 'din867-gear';

export interface StandardPartParams {
  kind: StandardPartKind;
  size?: MetricSize;
  view?: 'top' | 'side';
  /** Bolt / SHCS shank length in mm (side view, default 30) */
  lengthMm?: number;
  /** Gear module m in mm (default 2) */
  gearModule?: number;
  /** Gear tooth count z (default 20, range 8..120) */
  gearTeeth?: number;
  /** Pressure angle in degrees (default 20) */
  pressureAngleDeg?: number;
  /** Gear central bore diameter in mm (default 10) */
  boreDiameter?: number;
  /** Add DIN 6885 keyway slot to gear bore */
  includeKeyway?: boolean;
}

const mkLine = (x1: number, y1: number, x2: number, y2: number, linetype: 'CONTINUOUS' | 'CENTER' | 'HIDDEN' = 'CONTINUOUS'): CadEntity => ({
  id: createId(),
  layer: '0',
  color: 'BYBLOCK',
  linetype,
  lineweight: -1,
  ltscale: 1,
  type: 'line',
  p1: pt(x1, y1),
  p2: pt(x2, y2),
});

const mkCircle = (cx: number, cy: number, r: number, linetype: 'CONTINUOUS' | 'CENTER' | 'HIDDEN' = 'CONTINUOUS'): CadEntity => ({
  id: createId(),
  layer: '0',
  color: 'BYBLOCK',
  linetype,
  lineweight: -1,
  ltscale: 1,
  type: 'circle',
  center: pt(cx, cy),
  radius: r,
});

const mkPoly = (pts: Point2D[], closed = true): CadEntity => ({
  id: createId(),
  layer: '0',
  color: 'BYBLOCK',
  linetype: 'CONTINUOUS',
  lineweight: -1,
  ltscale: 1,
  type: 'polyline',
  closed,
  vertices: pts.map((p) => ({ x: p.x, y: p.y })),
});

function hexPolygon(acrossFlats: number): Point2D[] {
  const rCirc = acrossFlats / Math.sqrt(3);
  return Array.from({ length: 6 }, (_, i) => polarPoint(pt(0, 0), rCirc, (i * Math.PI) / 3));
}

function addCenterCross(out: CadEntity[], r: number): void {
  const ext = r * 1.25;
  out.push(mkLine(-ext, 0, ext, 0, 'CENTER'));
  out.push(mkLine(0, -ext, 0, ext, 'CENTER'));
}

/**
 * Generate a true DIN 867 / ISO 53 involute spur gear closed polyline profile!
 */
export function buildInvoluteGearVertices(
  mod: number,
  teeth: number,
  pressureAngleDeg = 20,
): Point2D[] {
  const m = Math.max(0.25, mod);
  const z = Math.max(8, Math.min(120, Math.round(teeth)));
  const alpha = Math.max(14.5, Math.min(25, pressureAngleDeg)) * DEG2RAD;
  const rp = (m * z) / 2;              // pitch radius
  const ra = rp + m;                   // addendum (tip) radius
  const rf = Math.max(m * 0.5, rp - 1.25 * m); // dedendum (root) radius
  const rb = rp * Math.cos(alpha);     // base circle radius

  const invAlpha = Math.tan(alpha) - alpha;
  const halfToothAngle = Math.PI / (2 * z) + invAlpha;
  const pitchAngle = (2 * Math.PI) / z;

  const tMax = ra > rb ? Math.sqrt((ra / rb) ** 2 - 1) : 0.01;
  const tMin = rf > rb ? Math.sqrt((rf / rb) ** 2 - 1) : 0;
  const steps = 6;
  const pts: Point2D[] = [];

  for (let i = 0; i < z; i++) {
    const centerAng = i * pitchAngle;
    const rootAngleStart = centerAng - pitchAngle * 0.5;
    pts.push(polarPoint(pt(0, 0), rf, rootAngleStart));

    // Right-hand rising involute flank (from root to tip)
    const flankStartAng = centerAng - halfToothAngle;
    if (rf < rb) {
      pts.push(polarPoint(pt(0, 0), rf, flankStartAng));
    }
    for (let s = 0; s <= steps; s++) {
      const t = tMin + (tMax - tMin) * (s / steps);
      const r = rb * Math.sqrt(1 + t * t);
      const phi = t - Math.atan(t);
      pts.push(polarPoint(pt(0, 0), r, flankStartAng + phi));
    }

    // Falling involute flank (from tip back to root)
    const flankEndAng = centerAng + halfToothAngle;
    for (let s = steps; s >= 0; s--) {
      const t = tMin + (tMax - tMin) * (s / steps);
      const r = rb * Math.sqrt(1 + t * t);
      const phi = t - Math.atan(t);
      pts.push(polarPoint(pt(0, 0), r, flankEndAng - phi));
    }
    if (rf < rb) {
      pts.push(polarPoint(pt(0, 0), rf, flankEndAng));
    }
  }

  return pts;
}

/** Format numeric parameter into a safe, unambiguous block-name token (e.g. 35.5 -> "35p5"). */
function fmtPartToken(val: number): string {
  const rounded = Math.round(val * 100) / 100;
  return String(rounded).replace('-', 'm').replace('.', 'p');
}

/** DIN 6885-1 hub keyway lookup table (bore diameter `d` in mm -> `{ b, t2 }` in mm). */
const DIN_6885_1_KEYWAY_TABLE: ReadonlyArray<{ maxD: number; b: number; t2: number }> = [
  { maxD: 8, b: 2, t2: 1.0 },
  { maxD: 10, b: 3, t2: 1.4 },
  { maxD: 12, b: 4, t2: 1.8 },
  { maxD: 17, b: 5, t2: 2.3 },
  { maxD: 22, b: 6, t2: 2.8 },
  { maxD: 30, b: 8, t2: 3.3 },
  { maxD: 38, b: 10, t2: 3.3 },
  { maxD: 44, b: 12, t2: 3.3 },
  { maxD: 50, b: 14, t2: 3.8 },
  { maxD: 58, b: 16, t2: 4.3 },
  { maxD: 65, b: 18, t2: 4.4 },
  { maxD: 75, b: 20, t2: 4.9 },
  { maxD: 85, b: 22, t2: 5.4 },
  { maxD: 95, b: 25, t2: 5.4 },
  { maxD: 110, b: 28, t2: 6.4 },
  { maxD: 130, b: 32, t2: 7.4 },
  { maxD: 150, b: 36, t2: 8.4 },
  { maxD: 170, b: 40, t2: 9.4 },
  { maxD: 200, b: 45, t2: 10.4 },
  { maxD: Infinity, b: 50, t2: 11.4 },
];

export function lookupDin6885Keyway(boreMm: number): { b: number; t2: number } {
  for (const row of DIN_6885_1_KEYWAY_TABLE) {
    if (boreMm <= row.maxD) return { b: row.b, t2: row.t2 };
  }
  return { b: 50, t2: 11.4 };
}

function mmToDocUnitScale(units: CadDocument['settings']['units']): number {
  switch (units) {
    case 'mm':
      return 1;
    case 'cm':
      return 0.1;
    case 'm':
      return 0.001;
    case 'in':
      return 1 / 25.4;
    case 'ft':
      return 1 / 304.8;
    default:
      return 1;
  }
}

/**
 * Generate a named `BlockDefinition` for any ISO/DIN standard part or involute spur gear.
 */
export function buildStandardPartBlock(params: StandardPartParams): BlockDefinition {
  const size: MetricSize = params.size ?? 'M8';
  const spec = METRIC_FASTENER_TABLE[size] ?? METRIC_FASTENER_TABLE.M8;
  const view = params.view ?? 'top';
  const ents: CadEntity[] = [];
  let blockName = '';
  let description = '';

  switch (params.kind) {
    case 'iso4017-bolt': {
      const len = Math.max(spec.d * 1.5, params.lengthMm ?? 30);
      blockName = `ISO4017_${size}_${view === 'side' ? `L${fmtPartToken(len)}_SIDE` : 'TOP'}`;
      description = `ISO 4017 / DIN 933 Hex Bolt ${size} (${view}${view === 'side' ? `, L=${fmtPartToken(len)}mm` : ''})`;
      if (view === 'top') {
        ents.push(mkPoly(hexPolygon(spec.s), true));
        ents.push(mkCircle(0, 0, spec.s * 0.5));
        ents.push(mkCircle(0, 0, spec.d * 0.5, 'HIDDEN'));
        addCenterCross(ents, spec.s * 0.65);
      } else {
        const eHalf = spec.s / Math.sqrt(3);
        const rShaft = spec.d * 0.5;
        const rMinor = (spec.d - 1.2268 * spec.pitch) * 0.5;
        // Hex head outline (-k..0)
        ents.push(mkPoly([pt(-spec.k, -eHalf), pt(0, -eHalf), pt(0, eHalf), pt(-spec.k, eHalf)], true));
        ents.push(mkLine(-spec.k, -spec.s * 0.28, 0, -spec.s * 0.28));
        ents.push(mkLine(-spec.k, spec.s * 0.28, 0, spec.s * 0.28));
        // Threaded shaft (0..len) with 45° end chamfer
        const ch = Math.min(spec.pitch * 0.8, rShaft * 0.25);
        ents.push(
          mkPoly(
            [
              pt(0, -rShaft),
              pt(len - ch, -rShaft),
              pt(len, -(rShaft - ch)),
              pt(len, rShaft - ch),
              pt(len - ch, rShaft),
              pt(0, rShaft),
            ],
            true,
          ),
        );
        // Thread root lines
        ents.push(mkLine(0, -rMinor, len - ch, -rMinor, 'HIDDEN'));
        ents.push(mkLine(0, rMinor, len - ch, rMinor, 'HIDDEN'));
        ents.push(mkLine(-spec.k * 1.3, 0, len + spec.d * 0.4, 0, 'CENTER'));
      }
      break;
    }

    case 'iso4032-nut': {
      blockName = `ISO4032_${size}_${view.toUpperCase()}`;
      description = `ISO 4032 / DIN 934 Hex Nut ${size} (${view})`;
      if (view === 'top') {
        ents.push(mkPoly(hexPolygon(spec.s), true));
        ents.push(mkCircle(0, 0, spec.s * 0.5));
        ents.push(mkCircle(0, 0, (spec.d - 1.0825 * spec.pitch) * 0.5));
        ents.push(mkCircle(0, 0, spec.d * 0.5, 'HIDDEN'));
        addCenterCross(ents, spec.s * 0.65);
      } else {
        const eHalf = spec.s / Math.sqrt(3);
        ents.push(mkPoly([pt(0, -eHalf), pt(spec.m, -eHalf), pt(spec.m, eHalf), pt(0, eHalf)], true));
        ents.push(mkLine(0, -spec.s * 0.28, spec.m, -spec.s * 0.28));
        ents.push(mkLine(0, spec.s * 0.28, spec.m, spec.s * 0.28));
        ents.push(mkLine(0, -spec.d * 0.5, spec.m, -spec.d * 0.5, 'HIDDEN'));
        ents.push(mkLine(0, spec.d * 0.5, spec.m, spec.d * 0.5, 'HIDDEN'));
        ents.push(mkLine(-spec.m * 0.3, 0, spec.m * 1.3, 0, 'CENTER'));
      }
      break;
    }

    case 'iso7089-washer': {
      blockName = `ISO7089_${size}_${view.toUpperCase()}`;
      description = `ISO 7089 / DIN 125 Plain Washer ${size} (${view})`;
      if (view === 'top') {
        ents.push(mkCircle(0, 0, spec.washerD2 * 0.5));
        ents.push(mkCircle(0, 0, spec.washerD1 * 0.5));
        addCenterCross(ents, spec.washerD2 * 0.55);
      } else {
        ents.push(mkPoly([pt(0, -spec.washerD2 * 0.5), pt(spec.washerH, -spec.washerD2 * 0.5), pt(spec.washerH, spec.washerD2 * 0.5), pt(0, spec.washerD2 * 0.5)], true));
        ents.push(mkLine(0, -spec.washerD1 * 0.5, spec.washerH, -spec.washerD1 * 0.5, 'HIDDEN'));
        ents.push(mkLine(0, spec.washerD1 * 0.5, spec.washerH, spec.washerD1 * 0.5, 'HIDDEN'));
        ents.push(mkLine(-spec.washerH, 0, spec.washerH * 2, 0, 'CENTER'));
      }
      break;
    }

    case 'iso4762-shcs': {
      const len = Math.max(spec.d * 1.5, params.lengthMm ?? 25);
      blockName = `ISO4762_${size}_${view === 'side' ? `L${fmtPartToken(len)}_SIDE` : 'TOP'}`;
      description = `ISO 4762 / DIN 912 Socket Head Cap Screw ${size} (${view}${view === 'side' ? `, L=${fmtPartToken(len)}mm` : ''})`;
      if (view === 'top') {
        ents.push(mkCircle(0, 0, spec.shcsDk * 0.5));
        ents.push(mkPoly(hexPolygon(spec.shcsS), true));
        addCenterCross(ents, spec.shcsDk * 0.6);
      } else {
        const rHead = spec.shcsDk * 0.5;
        const rShaft = spec.d * 0.5;
        ents.push(mkPoly([pt(-spec.shcsK, -rHead), pt(0, -rHead), pt(0, rHead), pt(-spec.shcsK, rHead)], true));
        ents.push(mkPoly([pt(0, -rShaft), pt(len, -rShaft), pt(len, rShaft), pt(0, rShaft)], true));
        ents.push(mkLine(-spec.shcsK, -spec.shcsS * 0.5, -spec.shcsK * 0.4, -spec.shcsS * 0.5, 'HIDDEN'));
        ents.push(mkLine(-spec.shcsK, spec.shcsS * 0.5, -spec.shcsK * 0.4, spec.shcsS * 0.5, 'HIDDEN'));
        ents.push(mkLine(-spec.shcsK * 1.3, 0, len + spec.d * 0.4, 0, 'CENTER'));
      }
      break;
    }

    case 'iso273-hole': {
      const depth = Math.max(spec.cboreDepth * 2.5, params.lengthMm ?? 20);
      blockName =
        view === 'side'
          ? `ISO273_${size}_CBORE_D${fmtPartToken(depth)}_SIDE`
          : `ISO273_${size}_CBORE_TOP`;
      description = `ISO 273 Clearance & Counterbore Hole ${size} (${view}${view === 'side' ? `, D=${fmtPartToken(depth)}mm` : ''})`;
      if (view === 'top') {
        ents.push(mkCircle(0, 0, spec.clearanceMedium * 0.5));
        ents.push(mkCircle(0, 0, spec.cboreDia * 0.5));
        addCenterCross(ents, spec.cboreDia * 0.65);
      } else {
        const rClr = spec.clearanceMedium * 0.5;
        const rCb = spec.cboreDia * 0.5;
        ents.push(
          mkPoly(
            [
              pt(-rCb, 0),
              pt(-rCb, -spec.cboreDepth),
              pt(-rClr, -spec.cboreDepth),
              pt(-rClr, -depth),
              pt(rClr, -depth),
              pt(rClr, -spec.cboreDepth),
              pt(rCb, -spec.cboreDepth),
              pt(rCb, 0),
            ],
            false,
          ),
        );
        ents.push(mkLine(0, spec.d * 0.4, 0, -depth - spec.d * 0.4, 'CENTER'));
      }
      break;
    }

    case 'din867-gear': {
      const m = Math.max(0.25, params.gearModule ?? 2);
      const z = Math.max(8, Math.min(120, Math.round(params.gearTeeth ?? 20)));
      const pa = Math.max(14.5, Math.min(25, params.pressureAngleDeg ?? 20));
      const rp = (m * z) / 2;
      const rf = Math.max(0.5, rp - 1.25 * m);
      let bore = Math.max(0, Math.min((rp - 1.8 * m) * 2, params.boreDiameter ?? Math.max(4, Math.round(rp * 0.45))));
      let hasKw = Boolean(params.includeKeyway && bore >= 6);
      if (hasKw) {
        // Ensure DIN 6885-1 keyway top (rb + t2) maintains safe radial rim clearance below tooth root radius rf!
        const kwCheck = lookupDin6885Keyway(bore);
        const maxKeyTop = rf - Math.max(0.5, 0.5 * m);
        if (bore * 0.5 + kwCheck.t2 > maxKeyTop) {
          const clampedBore = Math.max(0, Math.floor((maxKeyTop - kwCheck.t2) * 2 * 10) / 10);
          if (clampedBore >= 6) {
            bore = clampedBore;
          } else {
            hasKw = false;
          }
        }
      }
      blockName = `DIN867_GEAR_M${fmtPartToken(m)}_Z${z}_PA${fmtPartToken(pa)}_B${fmtPartToken(bore)}${hasKw ? '_KW' : ''}`;
      description = `DIN 867 Involute Spur Gear m=${m}, z=${z}, alpha=${pa}deg, bore=${fmtPartToken(bore)}mm${hasKw ? ', DIN 6885-1 keyway' : ''}`;

      const gearPts = buildInvoluteGearVertices(m, z, pa);
      ents.push(mkPoly(gearPts, true));
      // Pitch circle (CENTER linetype)
      ents.push(mkCircle(0, 0, rp, 'CENTER'));
      // Central bore + optional DIN 6885-1 standard keyway
      if (bore > 0.5) {
        const rb = bore * 0.5;
        if (hasKw) {
          const { b: kw, t2: kh } = lookupDin6885Keyway(bore);
          const halfW = Math.min(kw * 0.5, rb * 0.85);
          const yJoin = Math.sqrt(Math.max(0, rb * rb - halfW * halfW));
          const aStart = Math.atan2(yJoin, halfW);
          const aEnd = Math.PI - aStart;
          const borePts: Point2D[] = [
            pt(halfW, yJoin),
            pt(halfW, rb + kh),
            pt(-halfW, rb + kh),
            pt(-halfW, yJoin),
          ];
          const arcSteps = 28;
          for (let s = 1; s < arcSteps; s++) {
            const ang = aEnd + ((Math.PI * 2 - (aEnd - aStart)) * s) / arcSteps;
            borePts.push(polarPoint(pt(0, 0), rb, ang));
          }
          ents.push(mkPoly(borePts, true));
        } else {
          ents.push(mkCircle(0, 0, rb));
        }
      }
      addCenterCross(ents, rp + m * 1.5);
      break;
    }
  }

  return {
    name: blockName,
    basePoint: pt(0, 0),
    entities: ents,
    description,
  };
}

/**
 * Insert a parametric ISO/DIN standard part into `doc` as a reusable named `BLOCK` + `INSERT`.
 * Automatically scales mm-based ISO/DIN geometry into `doc.settings.units` and never overwrites
 * an existing block definition that differs in geometry.
 */
export function insertStandardPartInDocument(
  doc: CadDocument,
  params: StandardPartParams,
  position: Point2D = pt(0, 0),
  rotationRad = 0,
): { doc: CadDocument; blockName: string; insertId: string } {
  const block = buildStandardPartBlock(params);
  let resolvedName = block.name;
  let nextBlocks = doc.blocks;
  const matchesBlock = (candidate: BlockDefinition | undefined): boolean =>
    Boolean(
      candidate &&
        candidate.description === block.description &&
        candidate.entities.length === block.entities.length,
    );
  const existing = doc.blocks[resolvedName];
  if (!existing) {
    nextBlocks = { ...doc.blocks, [resolvedName]: block };
  } else if (!matchesBlock(existing)) {
    // Disambiguate instead of silently mutating existing inserts — and reuse an already-disambiguated identical block!
    let suffix = 2;
    while (doc.blocks[`${block.name}_${suffix}`] && !matchesBlock(doc.blocks[`${block.name}_${suffix}`])) {
      suffix++;
    }
    resolvedName = `${block.name}_${suffix}`;
    if (!doc.blocks[resolvedName]) {
      nextBlocks = { ...doc.blocks, [resolvedName]: { ...block, name: resolvedName } };
    }
  }

  const unitScale = mmToDocUnitScale(doc.settings.units);
  const base = makeBaseProps(doc);
  const insertId = createId();
  const ins: InsertEntity = {
    ...base,
    id: insertId,
    type: 'insert',
    blockName: resolvedName,
    position: { ...position },
    scaleX: unitScale,
    scaleY: unitScale,
    rotation: rotationRad,
  };
  return {
    doc: { ...doc, blocks: nextBlocks, entities: [...doc.entities, ins] },
    blockName: resolvedName,
    insertId,
  };
}

// Keep unused rotatePoint export check happy if needed
export { rotatePoint };
