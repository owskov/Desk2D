import type { CadDocument, CadEntity, CadUnit, DrawingSettings } from './types';

/**
 * One linetype pattern unit on paper in a Desk2D drawing: 0.45 pt (DASHED 12 / 6 → 1.905 / 0.953 mm),
 * the length Desk2D has always printed.
 */
export const DESK2D_DASH_UNIT_MM = (0.45 * 25.4) / 72;

/**
 * Where a linetype is drawn:
 * - `model`: model space on screen, in SVG and in DXF/DWG (no print scale known);
 * - `plot`: model space printed on a sheet without viewports (`paperMmPerUnit` = paper mm per drawing unit);
 * - `viewport`: model space inside a sheet viewport (`paperMmPerUnit` of that viewport);
 * - `paper`: objects drawn on the sheet itself, in sheet millimetres.
 */
export type LinetypeSpace =
  | { kind: 'model' }
  | { kind: 'plot' | 'viewport'; paperMmPerUnit: number }
  | { kind: 'paper' };

export const MODEL_LINETYPE_SPACE: LinetypeSpace = { kind: 'model' };

function mmPerDrawingUnit(units: CadUnit): number {
  switch (units) {
    case 'in':
      return 25.4;
    case 'ft':
      return 304.8;
    case 'cm':
      return 10;
    case 'm':
      return 1000;
    default:
      return 1;
  }
}

/** True for a Desk2D drawing: the pattern keeps one length on paper at any print scale (the default). */
export function linetypesFollowPrintScale(settings: Pick<DrawingSettings, 'linetypeUnits'>): boolean {
  return settings.linetypeUnits !== 'drawing';
}

/**
 * The scale a Desk2D drawing is shown at on screen, in SVG and in DXF/DWG: the annotation scale when one is chosen,
 * otherwise the first sheet with a fixed print scale, otherwise 1:1.
 */
export function linetypeReferenceScale(doc: Pick<CadDocument, 'settings' | 'layouts'>): number {
  const anno = doc.settings.annotativeScale;
  if (anno !== undefined && Number.isFinite(anno) && anno > 0) return anno;
  for (const l of doc.layouts ?? []) if (Number.isFinite(l.scale) && l.scale > 0) return l.scale;
  return 1;
}

/**
 * Length of one pattern unit with LTSCALE applied, in the units of the space being drawn (drawing units; sheet mm
 * for `paper`). Multiply by the pattern number, the object's own scale and `blockLinetypeScale` for the dash length.
 */
export function linetypeUnitLength(doc: Pick<CadDocument, 'settings' | 'layouts'>, space: LinetypeSpace): number {
  const s = doc.settings;
  const lts = Number.isFinite(s.ltscale) && s.ltscale > 0 ? s.ltscale : 1;
  const uMm = mmPerDrawingUnit(s.units);
  if (linetypesFollowPrintScale(s)) {
    switch (space.kind) {
      case 'model':
        return (lts * DESK2D_DASH_UNIT_MM * linetypeReferenceScale(doc)) / uMm;
      case 'plot':
      case 'viewport':
        return (lts * DESK2D_DASH_UNIT_MM) / Math.max(1e-12, space.paperMmPerUnit);
      default:
        return lts * DESK2D_DASH_UNIT_MM;
    }
  }
  // DXF / DWG: pattern numbers are drawing units. Paper units are inches in an imperial drawing, else millimetres.
  const paperUnitMm = s.units === 'in' || s.units === 'ft' ? 25.4 : 1;
  const model = s.linetypeModelScale !== undefined && Number.isFinite(s.linetypeModelScale) && s.linetypeModelScale > 0 ? s.linetypeModelScale : 1;
  switch (space.kind) {
    case 'model':
    case 'plot':
      return lts * model;
    case 'viewport':
      return s.psltscale === false ? lts * model : (lts * paperUnitMm) / Math.max(1e-12, space.paperMmPerUnit);
    default:
      return lts * paperUnitMm;
  }
}

/**
 * Block insertion scale carried by an object resolved out of a block (`resolveInsertEntities`). Not for linetypes: a
 * pattern in a block keeps its length at any block scale, as other CAD programs draw it (dxf-doerbue-stiplet-01).
 */
const blockScales = new WeakMap<CadEntity, number>();

export function setBlockLinetypeScale(entity: CadEntity, scale: number): void {
  if (Number.isFinite(scale) && scale > 0 && Math.abs(scale - 1) > 1e-9) blockScales.set(entity, scale);
}

export function blockInsertionScale(entity: CadEntity): number {
  return blockScales.get(entity) ?? 1;
}

/**
 * The object's own linetype scale (CELTSCALE). The scale of the block it is in does not change the pattern, in a
 * Desk2D drawing or a DXF/DWG one: other CAD programs draw a dash in a block at LTSCALE × CELTSCALE whatever the
 * block's scale, mirroring or nesting (measured in the AutoCAD LT console, dxf-doerbue-stiplet-01).
 */
export function entityLinetypeFactor(entity: CadEntity, _settings?: Pick<DrawingSettings, 'linetypeUnits'>): number {
  return Number.isFinite(entity.ltscale) && entity.ltscale > 0 ? entity.ltscale : 1;
}

/**
 * The DXF/DWG `$LTSCALE` that gives other programs the same pattern Desk2D shows on screen: the drawing's own
 * LTSCALE for a DXF/DWG drawing; for a Desk2D drawing the length its pattern unit has at its reference scale.
 */
export function exchangeLtscale(doc: Pick<CadDocument, 'settings' | 'layouts'>): number {
  const s = doc.settings;
  const lts = Number.isFinite(s.ltscale) && s.ltscale > 0 ? s.ltscale : 1;
  if (!linetypesFollowPrintScale(s)) return lts;
  return Number(linetypeUnitLength(doc, MODEL_LINETYPE_SPACE).toPrecision(12));
}
