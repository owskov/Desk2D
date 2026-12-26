import type { CadDocument, LayoutConfig, PaperViewport } from '@core/types';
import { createId } from '@core/entityOps';
import { docUnitToMm, viewportPaperMmToModel, computeViewportModelTransform, paperSheetSizeMm, viewportModelToPaperMm } from '@core/paperSheet';
import { viewportDocument } from '@core/xrefLayerTable';
import { pointInPolygon, type Point2D } from '@geom/index';
import { viewportFitBox } from '@renderer/canvasRenderer';

// A sheet with no MVIEW frames shows the model automatically. Mirror the renderer's
// margins without adding an object to the drawing just because someone clicked it.
export function sheetViews(doc: CadDocument, layout: LayoutConfig): readonly PaperViewport[] {
  if (layout.viewports?.length) return layout.viewports;
  const { pw, ph } = paperSheetSizeMm(layout);
  const inset = layout.pageMargin === 'full' ? 0 : 10 + 4 * 25.4 / 72;
  const title = layout.showTitleBlock ? 22 : 0;
  return [{
    id: '', x: inset, y: inset + title, width: pw - 2 * inset, height: ph - 2 * inset - title,
    scale: layout.scale, camera: doc.camera, locked: false, frozenLayers: [],
  }];
}

function contains(v: PaperViewport, p: Point2D, slack = 0) {
  if (v.clipPolygon && v.clipPolygon.length >= 3) return pointInPolygon(p, v.clipPolygon);
  return p.x >= v.x - slack && p.y >= v.y - slack && p.x <= v.x + v.width + slack && p.y <= v.y + v.height + slack;
}

export function viewAt(views: readonly PaperViewport[], point: Point2D) {
  for (let i = views.length - 1; i >= 0; i--) if (contains(views[i], point)) return views[i];
  return null;
}

function viewBox(doc: CadDocument, vp: PaperViewport) {
  return viewportFitBox(viewportDocument(doc, vp), vp.frozenLayers);
}

export function changeScale(doc: CadDocument, vp: PaperViewport, scale: number): PaperViewport {
  if (vp.locked || scale === vp.scale || !Number.isFinite(scale) || scale < 0) return vp;
  const camera = vp.scale && vp.id ? vp.camera : { ...vp.camera, ...viewBox(doc, vp).center };
  return { ...vp, scale, camera };
}

/** The plotted extents, after VP Freeze and view twist, must fit on both sides of the actual centre. */
export function clippedView(doc: CadDocument, vp: PaperViewport) {
  if (!vp.scale) return false;
  const { center, size } = viewBox(doc, vp);
  const t = computeViewportModelTransform(vp.id ? vp : { ...vp, camera: { ...vp.camera, ...center } }, doc.settings.units);
  for (const x of [center.x - size.width / 2, center.x + size.width / 2]) {
    for (const y of [center.y - size.height / 2, center.y + size.height / 2]) {
      if (!contains(vp, viewportModelToPaperMm({ x, y }, t), 0.5)) return true;
    }
  }
  return false;
}

// Drag distances are in paper mm (+Y up). Fit must become a fixed camera
// on the first move, otherwise the next paint would centre it again.
export function panView(doc: CadDocument, vp: PaperViewport, delta: Point2D): PaperViewport {
  if (vp.locked || (!delta.x && !delta.y)) return vp;
  const fit = viewBox(doc, vp);
  const camera = vp.id ? vp.camera : { ...vp.camera, ...fit.center };
  const t = computeViewportModelTransform({ ...vp, camera }, doc.settings.units, fit);
  const center = viewportPaperMmToModel({ x: t.paperCx - delta.x, y: t.paperCy - delta.y }, t);
  const scale = vp.scale || Number((docUnitToMm(doc.settings.units) / t.paperMmPerModelUnit).toPrecision(8));
  return { ...vp, scale, camera: { ...camera, ...center } };
}

export function updateView(doc: CadDocument, sheet: string, vp: PaperViewport, pan = false): CadDocument {
  const layout = doc.layouts.find(l => l.id === sheet);
  if (!layout || doc.activeSpace !== sheet) return doc;
  const current = sheetViews(doc, layout).find(v => v.id === vp.id);
  if (!current || current.locked || current === vp) return doc;
  const next = vp.id
    ? { ...layout, viewports: layout.viewports!.map(v => v.id === vp.id ? vp : v) }
    : pan ? { ...layout, viewports: [{ ...vp, id: createId('vp') }] }
    : { ...layout, scale: vp.scale };
  return { ...doc, layouts: doc.layouts.map(l => l === layout ? next : l) };
}
