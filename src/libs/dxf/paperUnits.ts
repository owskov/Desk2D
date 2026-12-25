import type { CadDocument, CadEntity, DimensionEntity } from '../core/types';
import { resolveDimStyle, scaleEntity } from '../core/entityOps';

// ark-tommer-forkert-01: Desk2D sheets are in millimetres. A layout whose Page Setup is in inches (AcDbPlotSettings
// 72=0) at 1:1 keeps its paper-space objects in inches, so the DXF and DWG readers convert them, together with the
// viewports, by the same factor. The plot scale (142 paper units = 143 drawing units) says what one paper-space unit
// is: an inch Page Setup on a millimetre drawing is normally "1 in = 25.4 units", whose objects are in millimetres
// already. 44/45 (the paper size) are always in millimetres, so the layout limits are checked against them.

export interface PaperUnitInput {
  /** AcDbPlotSettings 72: 0 = inches, 1 = millimetres. */
  plotPaperUnits?: number;
  /** AcDbPlotSettings 142 (paper units) and 143 (drawing units) of the plot scale. */
  scaleNum?: number;
  scaleDen?: number;
  /** Paper size in mm (44/45); 0 when unknown. */
  paperW: number;
  paperH: number;
  /** Layout limits in paper-space units; 0 when unknown. */
  limW: number;
  limH: number;
}

const INCH = 25.4;

/** Whether `w × h` mm is the sheet `pw × ph` mm (either way round), allowing for the printable-area margin. */
function isSheet(w: number, h: number, pw: number, ph: number): boolean {
  const [a, b] = [Math.max(w, h), Math.min(w, h)];
  const [c, d] = [Math.max(pw, ph), Math.min(pw, ph)];
  return Math.abs(a - c) <= 0.1 * c && Math.abs(b - d) <= 0.1 * d;
}

/** Millimetres per paper-space unit of one layout. 1 for a sheet that is already in millimetres. */
export function paperUnitMm(i: PaperUnitInput): number {
  const base = i.plotPaperUnits === 0 ? INCH : 1;
  const num = Number(i.scaleNum);
  const den = Number(i.scaleDen);
  let f = Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0 ? (base * num) / den : base;
  if (!(f > 1e-3 && f < 1e3)) f = base;
  if (i.paperW > 10 && i.paperH > 10 && i.limW > 0 && i.limH > 0) {
    const fits = (k: number) => isSheet(i.limW * k, i.limH * k, i.paperW, i.paperH);
    if (!fits(f)) {
      // The limits clearly say otherwise, and only one of inches and millimetres matches the sheet.
      const other = [1, INCH].filter((k) => Math.abs(k - f) > 1e-9 && fits(k));
      if (other.length === 1) f = other[0];
    }
  }
  return Number(f.toPrecision(10));
}

/**
 * The paper-space objects of one sheet in millimetres. Block definitions are not touched: an insert gets the factor
 * in its scale, its attributes move and grow with it. A dimension keeps the number it shows and the size of its
 * lettering and arrows on paper.
 */
export function paperEntitiesToMm(entities: CadEntity[], f: number, doc: CadDocument): CadEntity[] {
  if (!(f > 0) || Math.abs(f - 1) < 1e-9) return entities;
  return entities.map((e) => {
    const out = scaleEntity(e, { x: 0, y: 0 }, f) as CadEntity;
    out.ltscale = (e.ltscale || 1) * f;
    if (out.type === 'dimension') {
      const dim = out as DimensionEntity;
      const ds = resolveDimStyle(e as DimensionEntity, doc);
      const lfac = ds.linearFactor !== undefined && Number.isFinite(ds.linearFactor) && Math.abs(ds.linearFactor) > 1e-9 ? ds.linearFactor : 1;
      dim.dimScale = ((e as DimensionEntity).dimScale || ds.scale || 1) * f;
      dim.styleOverrides = { ...dim.styleOverrides, linearFactor: lfac / f };
    }
    return out;
  });
}
