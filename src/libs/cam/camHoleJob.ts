// cnc-kun-huller-01 & fokus-cnc-01: holes and shapes the router bit cannot cut, explained with their real size and
// true reason (e.g. dog-bone corners made for a smaller bit), written into the G-code header, and offered with a
// 1-click fix (switch bit or separate file with a narrower bit).

import { entityBBox, type CadDocument, type CadEntity, type CadUnit, type PolylineEntity } from '@core/index';
import { dist, isBBoxValid } from '@geom/index';
import {
  analyzeCamContours,
  CAM_TOOL_LIBRARY,
  getContourDepths,
  getContourTree,
  planKerfToolpaths,
  type CamToolPreset,
  type KerfPathInfo,
} from './camOps';
import { makeCustomRouterTool } from './camBitMemory';

const UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/**
 * Part outlines that enclose a hole of `ids` but are not in `ids` themselves. They are only used to tell the inside
 * of a part from the outside (the hole is cut as a hole, without tabs); they are not cut unless the user adds them.
 */
export function referenceOutlinesOf(doc: CadDocument, ids: readonly string[]): string[] {
  const tree = getContourTree(doc);
  const chosen = new Set(ids);
  const out = new Set<string>();
  for (const id of ids) {
    const node = tree.get(id);
    if (!node || node.depth % 2 === 0 || !node.parent || chosen.has(node.parent)) continue;
    out.add(node.parent);
  }
  return [...out];
}

/**
 * Outlines whose own kerf toolpath was made for a narrower cutter than `bitDia`, and that this bit does not fit
 * (document units). They are not "made for the wrong bit": they belong to the separate file of the narrower bit, so the
 * file of this bit leaves them out, as it leaves out any outline the bit does not fit.
 */
export function narrowKerfLeftOut(
  doc: CadDocument,
  partIds: readonly string[],
  bitDia: number,
  kerfInfo: ReadonlyMap<string, KerfPathInfo>,
): string[] {
  if (!(bitDia > 0)) return [];
  const narrow = partIds.filter((id) => {
    const k = kerfInfo.get(id);
    return !!k && k.fresh && k.width < bitDia - Math.max(bitDia * 0.01, 1e-9);
  });
  if (narrow.length === 0) return [];
  return planKerfToolpaths(doc, narrow, bitDia).result.collapsedIds;
}

/** One size of the left-out outlines: a round hole by its diameter (document units), anything else as null. */
export interface LeftOutSize {
  dia: number | null;
  count: number;
}

export type LeftOutReason = 'dogbone_bit_too_large' | 'round_hole_smaller' | 'narrow_feature';

export interface LeftOutDetail {
  id: string;
  isHole: boolean;
  /** Round hole diameter (document units), or null for non-circular shapes. */
  dia: number | null;
  /** Bounding box width/height (document units) for non-circular shapes. */
  width: number;
  height: number;
  reason: LeftOutReason;
  /** For `dogbone_bit_too_large`, the bit diameter (document units) the corner reliefs were made for. */
  dogboneBitDia: number | null;
}

/**
 * Detect dog-bone / T-bone relief arcs geometrically on a closed polyline (fallback when `camDogbone` metadata is
 * absent, e.g. after opening a DXF saved earlier). Returns the estimated bit diameter in document units, or null.
 */
function detectGeometricDogboneBitDia(pl: PolylineEntity, width: number, height: number, bitDiaDoc: number): number | null {
  if (!pl.closed || pl.vertices.length < 6) return null;
  // The shape itself must be clearly wider than the bit; otherwise it's genuinely a narrow slot/shape.
  if (Math.min(width, height) <= bitDiaDoc * 1.25) return null;
  const n = pl.vertices.length;
  let minArcRadius = Infinity;
  let tightReliefArcs = 0;
  for (let i = 0; i < n; i++) {
    const a = pl.vertices[i];
    const b = pl.vertices[(i + 1) % n];
    const bu = Math.abs(a.bulge ?? 0);
    if (bu < 0.05) continue;
    const chord = dist(a, b);
    if (chord <= 1e-6) continue;
    const theta = 4 * Math.atan(bu);
    const sinHalf = Math.sin(theta / 2);
    if (sinHalf <= 1e-6) continue;
    const r = chord / (2 * sinHalf);
    if (r > 1e-4 && r * 2 < bitDiaDoc * 1.005) {
      tightReliefArcs++;
      if (r < minArcRadius) minArcRadius = r;
    }
  }
  if (tightReliefArcs === 0 || !Number.isFinite(minArcRadius)) return null;
  // applyDogBoneFillets uses default 1 % clearance (rEff = r * 1.01), so divide by 1.01 to recover nominal bit size.
  const nominal = (minArcRadius * 2) / 1.01;
  return Number(nominal.toPrecision(3));
}

/**
 * Describe every left-out outline with its real size and real reason (e.g., a 100×50 mm cutout whose dog-bone corners
 * were made for a Ø6 mm bit while Ø6.35 mm is selected, rather than a generic "1 other shape narrower than the tool").
 */
export function describeLeftOutOutlines(
  doc: CadDocument,
  ids: readonly string[],
  bitDiaDoc: number,
  _units: CadUnit = doc.settings.units,
): LeftOutDetail[] {
  const analysis = analyzeCamContours(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const depths = getContourDepths(doc);
  const out: LeftOutDetail[] = [];
  for (const id of ids) {
    const e: CadEntity | undefined = analysis.contourById.get(id)?.entity ?? byId.get(id);
    if (!e) continue;
    const isHole = (depths.get(id) ?? 0) % 2 === 1;
    if (e.type === 'circle') {
      const dia = Number((e.radius * 2).toPrecision(6));
      out.push({ id, isHole, dia, width: dia, height: dia, reason: 'round_hole_smaller', dogboneBitDia: null });
      continue;
    }
    const bb = entityBBox(e, doc);
    let width = isBBoxValid(bb) ? Number((bb.maxX - bb.minX).toPrecision(4)) : 0;
    let height = isBBoxValid(bb) ? Number((bb.maxY - bb.minY).toPrecision(4)) : 0;
    const nominalPolySize = (pl: PolylineEntity) => {
      if (pl.vertices.length < 3) return;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const v of pl.vertices) {
        if (v.x < minX) minX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.x > maxX) maxX = v.x;
        if (v.y > maxY) maxY = v.y;
      }
      if (maxX > minX && maxY > minY) {
        width = Number((maxX - minX).toPrecision(4));
        height = Number((maxY - minY).toPrecision(4));
      }
    };
    if (e.camDogbone && e.camDogbone.bitDiameter > 0 && e.camDogbone.bitDiameter < bitDiaDoc - 1e-4) {
      if (e.type === 'polyline') nominalPolySize(e);
      out.push({
        id,
        isHole,
        dia: null,
        width,
        height,
        reason: 'dogbone_bit_too_large',
        dogboneBitDia: Number(e.camDogbone.bitDiameter.toPrecision(4)),
      });
      continue;
    }
    if (e.type === 'polyline') {
      const geoDb = detectGeometricDogboneBitDia(e, width, height, bitDiaDoc);
      if (geoDb !== null && geoDb < bitDiaDoc - 1e-4) {
        nominalPolySize(e);
        out.push({
          id,
          isHole,
          dia: null,
          width,
          height,
          reason: 'dogbone_bit_too_large',
          dogboneBitDia: geoDb,
        });
        continue;
      }
    }
    out.push({ id, isHole, dia: null, width, height, reason: 'narrow_feature', dogboneBitDia: null });
  }
  return out;
}

/** The left-out outlines by size, round holes first (smallest first), then the other shapes. */
export function leftOutSizes(doc: CadDocument, ids: readonly string[]): LeftOutSize[] {
  const analysis = analyzeCamContours(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const round = new Map<string, LeftOutSize>();
  let other = 0;
  for (const id of ids) {
    const e = analysis.contourById.get(id)?.entity ?? byId.get(id);
    if (e?.type === 'circle') {
      const dia = Number((e.radius * 2).toPrecision(6));
      const key = String(dia);
      const s = round.get(key) ?? { dia, count: 0 };
      s.count++;
      round.set(key, s);
    } else other++;
  }
  const out = [...round.values()].sort((a, b) => a.dia! - b.dia!);
  if (other > 0) out.push({ dia: null, count: other });
  return out;
}

/**
 * Pure-ASCII summary for the G-code header (`; NOT CUT: ...`):
 * keeps `2 x D4 mm` for round holes and names non-round cutouts with their size and dog-bone reason when supplied.
 */
export function leftOutHeaderText(
  sizes: readonly LeftOutSize[],
  k: number,
  units: string,
  details?: readonly LeftOutDetail[],
): string {
  if (details && details.length > 0 && details.some((d) => d.dia === null)) {
    const round = new Map<string, { dia: number; count: number }>();
    const nonRound = new Map<string, { label: string; count: number }>();
    for (const d of details) {
      if (d.dia !== null) {
        const outDia = Number((d.dia * k).toFixed(3));
        const key = String(outDia);
        const cur = round.get(key) ?? { dia: outDia, count: 0 };
        cur.count++;
        round.set(key, cur);
      } else {
        const w = Number((d.width * k).toFixed(1));
        const h = Number((d.height * k).toFixed(1));
        const kind = d.isHole ? 'cutout' : 'part';
        const reason =
          d.reason === 'dogbone_bit_too_large' && d.dogboneBitDia !== null
            ? ` - dog-bone corners for ${Number((d.dogboneBitDia * k).toFixed(3))} ${units} bit`
            : '';
        const label = w > 0 && h > 0 ? `${w}x${h} ${units} ${kind}${reason}` : `other shape${reason}`;
        const cur = nonRound.get(label) ?? { label, count: 0 };
        cur.count++;
        nonRound.set(label, cur);
      }
    }
    const parts = [
      ...[...round.values()].sort((a, b) => a.dia - b.dia).map((r) => `${r.count} x D${r.dia} ${units}`),
      ...[...nonRound.values()].map((nr) => `${nr.count} x ${nr.label}`),
    ];
    return parts.join(', ');
  }
  return sizes
    .map((s) => (s.dia === null ? `${s.count} x other shape` : `${s.count} x D${Number((s.dia * k).toFixed(3))} ${units}`))
    .join(', ');
}

const isInchTool = (t: CamToolPreset) => /in$/.test(t.id);

/**
 * The bit for the left-out outlines: the widest end mill (library presets + any dog-bone bit diameter recorded on the
 * skipped outlines) that is narrower than `currentMm` and fits every one of them (the kerf planner decides).
 * Library bits of the drawing's own unit system come first; custom dog-bone sizes are included when wider than the
 * fitting library bit (e.g. a Ø4 mm dog-bone cutout suggests Ø4 mm instead of dropping down to Ø3 mm).
 */
export function fitBitForOutlines(doc: CadDocument, ids: readonly string[], currentMm: number): CamToolPreset | null {
  if (ids.length === 0) return null;
  const units = doc.settings.units;
  const k = UNIT_TO_MM[units] ?? 1;
  const imperial = units === 'in' || units === 'ft';
  const fitsMm = (mm: number) => planKerfToolpaths(doc, ids, Number((mm / k).toPrecision(4))).result.collapsedIds.length === 0;

  const narrowerLib = CAM_TOOL_LIBRARY.filter((t) => t.kind === 'endmill' && t.diameterMm < currentMm - 1e-9)
    .sort((a, b) => b.diameterMm - a.diameterMm);
  const own = narrowerLib.filter((t) => isInchTool(t) === imperial);
  const libBest = own.find((t) => fitsMm(t.diameterMm)) ?? narrowerLib.filter((t) => isInchTool(t) !== imperial).find((t) => fitsMm(t.diameterMm)) ?? null;

  // Check dog-bone bit diameters on the skipped outlines (supports custom diameters such as Ø4 mm!)
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const dbCandidatesMm = new Set<number>();
  for (const id of ids) {
    const e = byId.get(id);
    if (e?.camDogbone && e.camDogbone.bitDiameter > 0) {
      const mm = Number((e.camDogbone.bitDiameter * k).toPrecision(5));
      if (mm < currentMm - 1e-4 && (!libBest || mm > libBest.diameterMm + 1e-4)) {
        dbCandidatesMm.add(mm);
      }
    }
  }
  const sortedCustom = [...dbCandidatesMm].sort((a, b) => b - a);
  for (const mm of sortedCustom) {
    if (fitsMm(mm)) {
      return makeCustomRouterTool(mm, imperial ? 'in' : 'mm');
    }
  }
  return libBest;
}
