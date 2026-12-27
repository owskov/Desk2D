import { DEG2RAD, Point2D, PolylineVertex, pt, polarPoint, rotatePoint } from '@geom/index';
import { isSteelFamily, steelSection, steelFamilies, steelSizes, type HollowStandard, type SteelFamily } from './steelSections';
import {
  BlockAttributeDef,
  BlockDefinition,
  attributeDefaultValues,
  CadDocument,
  CadEntity,
  createId,
  InsertEntity,
  makeBaseProps,
  METRIC_FASTENER_TABLE,
  METRIC_SIZES,
  MetricFastenerSpec,
  MetricSize,
  sameBlockSize,
} from '@core/index';

export { METRIC_FASTENER_TABLE, METRIC_SIZES };
export type { MetricFastenerSpec, MetricSize };

/**
 * GAP-14: Parametric ISO / DIN Standard Mechanical Parts & Involute Spur Gears (Pure TypeScript, zero deps).
 * Follows dimensional tables from ISO 4017 (DIN 933), ISO 4032 (DIN 934), ISO 7089 (DIN 125),
 * ISO 4762 (DIN 912), ISO 273 (clearance/counterbore holes), and DIN 867 / ISO 53 involute gears.
 */

export type StandardPartKind =
  | SteelFamily
  | 'iso4017-bolt'
  | 'iso4032-nut'
  | 'iso7089-washer'
  | 'iso4762-shcs'
  | 'iso273-hole'
  | 'din867-gear';

export interface StandardPartParams {
  kind: StandardPartKind;
  steelSize?: string;
  hollowStandard?: HollowStandard;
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

const mkPoly = (pts: PolylineVertex[], closed = true): CadEntity => ({
  id: createId(),
  layer: '0',
  color: 'BYBLOCK',
  linetype: 'CONTINUOUS',
  lineweight: -1,
  ltscale: 1,
  type: 'polyline',
  closed,
  vertices: pts.map(p => ({ ...p })),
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
  const rounded = Math.round(val * 10000) / 10000;
  const safe = rounded === 0 && val !== 0 ? Number(val.toPrecision(3)) : rounded;
  return String(safe).replace('-', 'm').replace('.', 'p');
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
  let attDefs: BlockAttributeDef[] = [];

  const mkHiddenBomAtt = (tag: string, prompt: string, defaultValue: string, yOffset: number): BlockAttributeDef => ({
    tag,
    prompt,
    defaultValue,
    position: pt(0, yOffset),
    height: 2.5,
    invisible: true,
  });

  if (isSteelFamily(params.kind)) {
    const section = steelSection(params.kind, params.steelSize, params.hollowStandard);
    const standardId = section.standard.replace(' ', '');
    blockName = `${params.kind}_${section.size}_${standardId}`;
    description = `${section.name} · ${section.standard} · ${section.dimensions} mm`;
    attDefs = [
      mkHiddenBomAtt('PART_NO', 'PART_NO', section.name, 0),
      mkHiddenBomAtt('STANDARD', 'STANDARD', section.standard, -4),
      mkHiddenBomAtt('SIZE', 'SIZE', section.size, -8),
    ];
    for (const vertices of section.contours) ents.push(mkPoly(vertices));
    for (const radius of section.circles) ents.push(mkCircle(0, 0, radius));
  } else switch (params.kind) {
    case 'iso4017-bolt': {
      const rawLen = params.lengthMm !== undefined && Number.isFinite(params.lengthMm) ? params.lengthMm : 30;
      const len = Math.max(1, rawLen);
      blockName = `ISO4017_${size}_${view === 'side' ? `L${fmtPartToken(len)}_SIDE` : 'TOP'}`;
      description = `ISO 4017 / DIN 933 Hex Bolt ${size} (${view}${view === 'side' ? `, L=${fmtPartToken(len)}mm` : ''})`;
      attDefs = [
        mkHiddenBomAtt('PART_NO', 'ISO Bolt Part Number', view === 'side' ? `ISO4017-${size}x${fmtPartToken(len)}` : `ISO4017-${size}`, 0),
        mkHiddenBomAtt('STANDARD', 'Fastener Standard', 'ISO 4017', -4),
        mkHiddenBomAtt('SIZE', 'Metric Thread Size', size, -8),
      ];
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
        const ch = Math.min(spec.pitch * 0.8, rShaft * 0.25, len * 0.4);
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
      attDefs = [
        mkHiddenBomAtt('PART_NO', 'ISO Nut Part Number', `ISO4032-${size}`, 0),
        mkHiddenBomAtt('STANDARD', 'Fastener Standard', 'ISO 4032', -4),
        mkHiddenBomAtt('SIZE', 'Metric Thread Size', size, -8),
      ];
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
      attDefs = [
        mkHiddenBomAtt('PART_NO', 'ISO Washer Part Number', `ISO7089-${size}`, 0),
        mkHiddenBomAtt('STANDARD', 'Washer Standard', 'ISO 7089', -4),
        mkHiddenBomAtt('SIZE', 'Nominal Size', size, -8),
      ];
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
      const rawLen = params.lengthMm !== undefined && Number.isFinite(params.lengthMm) ? params.lengthMm : 25;
      const len = Math.max(1, rawLen);
      blockName = `ISO4762_${size}_${view === 'side' ? `L${fmtPartToken(len)}_SIDE` : 'TOP'}`;
      description = `ISO 4762 / DIN 912 Socket Head Cap Screw ${size} (${view}${view === 'side' ? `, L=${fmtPartToken(len)}mm` : ''})`;
      attDefs = [
        mkHiddenBomAtt('PART_NO', 'ISO Cap Screw Part Number', view === 'side' ? `ISO4762-${size}x${fmtPartToken(len)}` : `ISO4762-${size}`, 0),
        mkHiddenBomAtt('STANDARD', 'Fastener Standard', 'ISO 4762', -4),
        mkHiddenBomAtt('SIZE', 'Metric Thread Size', size, -8),
      ];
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
      const minDepth = Number((spec.cboreDepth + 0.1).toFixed(1));
      const defaultDepth = Math.max(20, Math.ceil(spec.cboreDepth + 2));
      const rawDepth = params.lengthMm !== undefined && Number.isFinite(params.lengthMm) ? params.lengthMm : defaultDepth;
      const depth = Math.max(minDepth, rawDepth);
      blockName =
        view === 'side'
          ? `ISO273_${size}_CBORE_D${fmtPartToken(depth)}_SIDE`
          : `ISO273_${size}_CBORE_TOP`;
      description = `ISO 273 Clearance & Counterbore Hole ${size} (${view}${view === 'side' ? `, D=${fmtPartToken(depth)}mm` : ''})`;
      attDefs = [
        mkHiddenBomAtt('PART_NO', 'ISO Hole Spec', `ISO273-${size}-CBORE`, 0),
        mkHiddenBomAtt('STANDARD', 'Hole Standard', 'ISO 273', -4),
        mkHiddenBomAtt('SIZE', 'Nominal Fastener Size', size, -8),
      ];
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
      const rawBore =
        params.boreDiameter !== undefined && Number.isFinite(params.boreDiameter)
          ? params.boreDiameter
          : Math.max(4, Math.round(rp * 0.45));
      let bore = Math.max(0, Math.min((rp - 1.8 * m) * 2, rawBore));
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
      attDefs = [
        mkHiddenBomAtt('PART_NO', 'Gear Part Number', `DIN867-M${fmtPartToken(m)}-Z${z}`, 0),
        mkHiddenBomAtt('STANDARD', 'Gear Standard', 'DIN 867 / ISO 53', -4),
        mkHiddenBomAtt('SPEC', 'Gear Specification', `m=${m}, z=${z}, alpha=${pa}deg`, -8),
      ];

      const gearPts = buildInvoluteGearVertices(m, z, pa);
      ents.push(mkPoly(gearPts, true));
      // Pitch circle (CENTER linetype)
      ents.push(mkCircle(0, 0, rp, 'CENTER'));
      // Central bore + optional DIN 6885-1 standard keyway (0 means no hole; draw every positive bore diameter)
      if (bore > 0) {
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
    ...(attDefs.length > 0 ? { attDefs } : {}),
    // ISO/DIN parts are drawn in mm in every drawing: INSERT and Paste read this to give them their real size.
    units: 'mm',
  };
}

const STANDARD_PART_NAME_RE = /^(?:(?:ISO4017|ISO4032|ISO7089|ISO4762|DIN867_GEAR)_|(?:HEA|HEB|IPE|UPN|SHS|RHS|CHS)_[\d.x]+_EN10(?:365|210|219)(?:_\d+)?$)/;

/** A block STDPART or GEAR made (its name), for example in a drawing saved before blocks kept their unit. */
export function isStandardPartBlockName(name: string): boolean {
  return STANDARD_PART_NAME_RE.test(name);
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
  // Same part and same size: a definition pasted from a drawing with other units has another size under the same
  // name, and reusing it would make this part that many times too large (indsaet-tommer-rest-01).
  const matchesBlock = (candidate: BlockDefinition | undefined): boolean =>
    Boolean(
      candidate &&
        candidate.description === block.description &&
        candidate.entities.length === block.entities.length &&
        (candidate.units === undefined || candidate.units === block.units) &&
        sameBlockSize(candidate, block),
    );
  // A reused definition from before blocks kept their unit, of exactly the size made here, is in mm: say so.
  const knowUnit = (name: string) => {
    const def = nextBlocks[name];
    if (def && def.units === undefined) nextBlocks = { ...nextBlocks, [name]: { ...def, units: block.units } };
  };
  const existing = doc.blocks[resolvedName];
  if (!existing) {
    nextBlocks = { ...doc.blocks, [resolvedName]: block };
  } else if (matchesBlock(existing)) {
    knowUnit(resolvedName);
  } else {
    // Disambiguate instead of silently mutating existing inserts — and reuse an already-disambiguated identical block!
    let suffix = 2;
    while (doc.blocks[`${block.name}_${suffix}`] && !matchesBlock(doc.blocks[`${block.name}_${suffix}`])) {
      suffix++;
    }
    resolvedName = `${block.name}_${suffix}`;
    if (!doc.blocks[resolvedName]) {
      nextBlocks = { ...doc.blocks, [resolvedName]: { ...block, name: resolvedName } };
    } else {
      knowUnit(resolvedName);
    }
  }

  const unitScale = mmToDocUnitScale(doc.settings.units);
  const base = makeBaseProps(doc);
  const insertId = createId();
  const attributes = attributeDefaultValues(block.attDefs);
  const ins: InsertEntity = {
    ...base,
    id: insertId,
    type: 'insert',
    blockName: resolvedName,
    position: { ...position },
    scaleX: unitScale,
    scaleY: unitScale,
    rotation: rotationRad,
    ...(attributes ? { attributes } : {}),
  };
  return {
    doc: { ...doc, blocks: nextBlocks, entities: [...doc.entities, ins] },
    blockName: resolvedName,
    insertId,
  };
}

export interface ParametricStandardPartCatalogItem {
  id: string;
  kind: StandardPartKind;
  name: string;
  subtitle: string;
  isMetricFastener: boolean;
  block: BlockDefinition;
}

interface ParametricPartFamilyMeta {
  kind: StandardPartKind;
  isMetricFastener: boolean;
  label: (size: MetricSize, view: 'top' | 'side', lengthMm: number) => string;
  subtitle: (size: MetricSize, view: 'top' | 'side') => string;
  keywords: readonly string[];
}

const METRIC_SIZE_LOWER_SET = new Set<string>(METRIC_SIZES.map((s) => s.toLowerCase()));

const PARAMETRIC_PART_FAMILIES: readonly ParametricPartFamilyMeta[] = [
  {
    kind: 'iso4017-bolt',
    isMetricFastener: true,
    label: (sz, v, len) => `ISO 4017 Hex Bolt ${sz}${v === 'side' ? ` × ${len}` : ''}`,
    subtitle: (sz, v) => `ISO Parts · M3–M24 (s=${METRIC_FASTENER_TABLE[sz].s} mm, ${v})`,
    keywords: ['iso', 'din', '4017', '933', 'hex', 'bolt', 'fastener', 'screw', 'metric', 'mechanical', 'hardware', 'stdpart', 'bolt', 'sekskant', 'top', 'plan', 'side', 'elevation'],
  },
  {
    kind: 'iso4032-nut',
    isMetricFastener: true,
    label: (sz) => `ISO 4032 Hex Nut ${sz}`,
    subtitle: (sz, v) => `ISO Parts · M3–M24 (s=${METRIC_FASTENER_TABLE[sz].s} mm, ${v})`,
    keywords: ['iso', 'din', '4032', '934', 'hex', 'nut', 'fastener', 'metric', 'mechanical', 'hardware', 'stdpart', 'møtrik', 'motrik', 'top', 'plan', 'side', 'elevation'],
  },
  {
    kind: 'iso7089-washer',
    isMetricFastener: true,
    label: (sz) => `ISO 7089 Plain Washer ${sz}`,
    subtitle: (sz, v) => `ISO Parts · M3–M24 (Ø${METRIC_FASTENER_TABLE[sz].washerD2} mm, ${v})`,
    keywords: ['iso', 'din', '7089', '125', 'plain', 'flat', 'washer', 'fastener', 'metric', 'mechanical', 'hardware', 'stdpart', 'skive', 'top', 'plan', 'side', 'elevation'],
  },
  {
    kind: 'iso4762-shcs',
    isMetricFastener: true,
    label: (sz, v, len) => `ISO 4762 Socket Cap Screw ${sz}${v === 'side' ? ` × ${len}` : ''}`,
    subtitle: (sz, v) => `ISO Parts · M3–M24 (SHCS, ${v})`,
    keywords: ['iso', 'din', '4762', '912', 'socket', 'head', 'cap', 'screw', 'shcs', 'allen', 'unbrako', 'inbus', 'bolt', 'fastener', 'metric', 'mechanical', 'hardware', 'stdpart', 'skrue', 'top', 'plan', 'side', 'elevation'],
  },
  {
    kind: 'iso273-hole',
    isMetricFastener: true,
    label: (sz) => `ISO 273 Counterbore Hole ${sz}`,
    subtitle: (sz, v) => `ISO Parts · M3–M24 (Ø${METRIC_FASTENER_TABLE[sz].clearanceMedium}/Ø${METRIC_FASTENER_TABLE[sz].cboreDia} mm, ${v})`,
    keywords: ['iso', '273', 'clearance', 'counterbore', 'cbore', 'hole', 'tapped', 'thread', 'drill', 'fastener', 'metric', 'mechanical', 'stdpart', 'hul', 'forsænkning', 'top', 'plan', 'side', 'section'],
  },
  {
    kind: 'din867-gear',
    isMetricFastener: false,
    label: () => 'DIN 867 Involute Spur Gear (m=2, z=20)',
    subtitle: () => 'ISO Parts · Parametric gear (STDPART)',
    keywords: ['din', '867', 'iso', '53', 'involute', 'spur', 'gear', 'cog', 'tooth', 'teeth', 'keyway', 'mechanical', 'stdpart', 'tandhjul'],
  },
];

export const PARAMETRIC_STANDARD_PART_COUNT = PARAMETRIC_PART_FAMILIES.length;

/**
 * Search and materialize parametric ISO/DIN standard part cards for the unified Symbol Library.
 * Automatically parses metric size tokens (`m3`–`m24`) and view hints (`top` / `side`) from the query
 * so searching e.g. `"bolt m10"`, `"m12"`, `"nut"`, `"washer"`, `"unbrako"`, or `"gear"` produces
 * exact ISO/DIN blocks from `buildStandardPartBlock` (single source of truth).
 */
export function searchParametricStandardParts(
  query: string,
  defaults: { size?: MetricSize; view?: 'top' | 'side'; lengthMm?: number } = {},
): {
  effectiveSize: MetricSize;
  effectiveView: 'top' | 'side';
  matchedSize?: MetricSize;
  matchedView?: 'top' | 'side';
  items: ParametricStandardPartCatalogItem[];
} {
  const rawTokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let matchedSize: MetricSize | undefined;
  let matchedView: 'top' | 'side' | undefined;
  const searchTokens: string[] = [];

  for (const tok of rawTokens) {
    if (METRIC_SIZE_LOWER_SET.has(tok)) {
      matchedSize = tok.toUpperCase() as MetricSize;
      continue;
    }
    if (tok === 'side' || tok === 'elevation' || tok === 'section') {
      matchedView = 'side';
      continue;
    }
    if (tok === 'top' || tok === 'plan') {
      matchedView = 'top';
      continue;
    }
    searchTokens.push(tok);
  }

  const effectiveSize: MetricSize = matchedSize ?? defaults.size ?? 'M10';
  const effectiveView: 'top' | 'side' = matchedView ?? defaults.view ?? 'top';
  const lengthMm = Math.max(5, defaults.lengthMm ?? 30);

  const matchedFamilies = PARAMETRIC_PART_FAMILIES.filter((fam) => {
    if (matchedSize && !fam.isMetricFastener) return false;
    if (matchedView && !fam.isMetricFastener && searchTokens.length === 0) return false;
    if (searchTokens.length === 0) return true;
    const haystack = [
      fam.kind,
      fam.label(effectiveSize, effectiveView, lengthMm),
      ...fam.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return searchTokens.every((tok) => haystack.includes(tok));
  });

  const items: ParametricStandardPartCatalogItem[] = matchedFamilies.map((fam) => {
    const block =
      fam.kind === 'din867-gear'
        ? buildStandardPartBlock({ kind: 'din867-gear', gearModule: 2, gearTeeth: 20, boreDiameter: 10, includeKeyway: true })
        : buildStandardPartBlock({
            kind: fam.kind,
            size: effectiveSize,
            view: effectiveView,
            lengthMm,
          });
    return {
      id: `STDPART-${fam.kind}`,
      kind: fam.kind,
      name: fam.label(effectiveSize, effectiveView, lengthMm),
      subtitle: fam.subtitle(effectiveSize, effectiveView),
      isMetricFastener: fam.isMetricFastener,
      block,
    };
  });

  // Keep the unfiltered fastener palette compact. A section designation
  // (e.g. HEA200 or RHS 100 × 50 × 5) opens the corresponding catalogue.
  const designation = query.toUpperCase().replace(/\s/g, '').replace(/×/g, 'X').replace(/,/g, '.');
  const family = steelFamilies.find(f => designation.startsWith(f));
  if (family) {
    for (const steelSize of steelSizes(family)) {
      if (!(family + steelSize.toUpperCase()).startsWith(designation)) continue;
      const block = buildStandardPartBlock({ kind: family, steelSize });
      items.push({
        id: 'STDPART-' + block.name, kind: family, name: family + ' ' + steelSize,
        subtitle: block.description!, isMetricFastener: false, block,
      });
    }
  }
  return { effectiveSize, effectiveView, matchedSize, matchedView, items };
}

// Keep unused rotatePoint export check happy if needed
export { rotatePoint };
