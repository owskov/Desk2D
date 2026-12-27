// What a plot actually prints, and its extents. One rule for the PDF writer, the PDF dialog's preview and sheet
// warning, tiled print, Publish, Batch Export and Send as ZIP: an object prints when it is visible, its layer is
// on, thawed (also in the viewport) and has Plot turned on. DEFPOINTS and other Plot-off layers never print, so they
// must not push or shrink the drawing on the sheet. Zoom on screen keeps using documentBBox (everything visible).

import {
  bboxFromPoints,
  bboxIntersects,
  bboxUnion,
  emptyBBox,
  isBBoxValid,
  matApply,
  matBlockTransform,
  matInvert,
  type BBox,
  type Point2D,
} from '@geom/index';
import type { CadDocument, CadEntity, InsertEntity, LayoutConfig, PlotAreaChoice, XrefEntity } from './types';
import { pointMarkerReach, pointMarkerShape } from './pointMarker';
import { resolvePlotArea } from './plotArea';
import { getLayer } from './colors';
import {
  clipEntitiesToPolygon,
  entityBBox,
  entityExtentsBBox,
  getDocumentSceneIndex,
  isLargeDocumentForIndex,
  someConstructionLine,
  transformEntityByMatrix,
} from './entityOps';
import { resolveDynamicInsertEntities } from './blockOps';
import { xrefChildDoc } from './xrefLayers';
import { viewportDocument, xrefChildFrozen } from './xrefLayerTable';
import { trFmt, trUi, type AppLanguage } from './i18n';
import { historyLine, historyPart } from './historyMessage';

/** The PDF writer stops at this block depth too. */
const MAX_PLOT_DEPTH = 8;

/** Lower-cased layer names, e.g. the layers frozen in one viewport. */
export function lowerLayerSet(names?: Iterable<string>): Set<string> {
  const out = new Set<string>();
  if (names) for (const n of names) out.add(n.toLowerCase());
  return out;
}

/** Only visible plotted points can affect the fitting margin. */
export function plotPointSettings(doc: CadDocument, frozen?: ReadonlySet<string>) {
  return doc.entities.some(e => e.type === 'point' && isEntityPlotted(e, doc, frozen)) ? doc.settings : undefined;
}

/**
 * True when the PDF prints `entity` (blocks: the reference itself; its contents are checked one by one).
 * `frozenLayers` holds lower-cased names frozen in the viewport being plotted.
 */
export function isEntityPlotted(entity: CadEntity, doc: CadDocument, frozenLayers?: ReadonlySet<string>): boolean {
  if (entity.visible === false) return false;
  const layer = getLayer(doc, entity.layer);
  if (layer && (!layer.visible || layer.frozen)) return false;
  const hasFrozen = Boolean(frozenLayers && frozenLayers.size > 0);
  const maybeNonPrintable = Boolean(layer && layer.printable === false);
  if (!hasFrozen && !maybeNonPrintable) return true;
  const lower = entity.layer.toLowerCase();
  if (hasFrozen && frozenLayers!.has(lower)) return false;
  // getLayer falls back to layer 0 for an unknown name: only the layer of that exact name decides Plot.
  return !(maybeNonPrintable && layer!.name.toLowerCase() === lower);
}

/** Does any layer (including loaded XREF child layers) keep its objects off the plot? */
function hasPlotOffLayer(doc: CadDocument): boolean {
  for (const l of doc.layers) if (l.printable === false) return true;
  for (const e of doc.entities) {
    if (e.type !== 'xref' || !e.loaded) continue;
    if (e.layers?.some((l) => l.printable === false)) return true;
  }
  return false;
}

/** True when an XREF itself is unloaded or carries any Plot-off layer in its own layer table. */
function xrefHasOwnPlotExclusion(xref: XrefEntity): boolean {
  if (!xref.loaded) return true;
  if (xref.layers) {
    for (let i = 0; i < xref.layers.length; i++) {
      if (xref.layers[i].printable === false) return true;
    }
  }
  return false;
}

function entitiesNeedPrintedBBox(
  entities: readonly CadEntity[],
  doc: CadDocument,
  seenBlocks: Set<string>,
  depth: number,
): boolean {
  if (depth > MAX_PLOT_DEPTH) return false;
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e.type === 'xref') {
      if (
        xrefHasOwnPlotExclusion(e) ||
        (e.clipPolygon && e.clipPolygon.length >= 3) ||
        entitiesNeedPrintedBBox(e.entities, doc, seenBlocks, depth + 1)
      ) {
        return true;
      }
    } else if (e.type === 'insert') {
      if (e.clipPolygon && e.clipPolygon.length >= 3) return true;
      if (seenBlocks.has(e.blockName)) continue;
      seenBlocks.add(e.blockName);
      const blk = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
      if (blk && entitiesNeedPrintedBBox(blk.entities, doc, seenBlocks, depth + 1)) return true;
    }
  }
  return false;
}

/**
 * True when an INSERT needs `printedBBox` even without host Plot-off layers: it (or a nested block/XREF) is clipped,
 * or contains an unloaded XREF or an XREF with its own Plot-off layer.
 * Uses the scene index's compiled data in large drawings so ordinary blocks stay O(1).
 */
function insertNeedsPrintedBBox(ins: InsertEntity, doc: CadDocument): boolean {
  if (ins.clipPolygon && ins.clipPolygon.length >= 3) return true;
  if (isLargeDocumentForIndex(doc)) {
    const compiled = getDocumentSceneIndex(doc).compiledInserts.get(ins.id);
    if (compiled) {
      if (compiled.leaves.length === 0) return true;
      for (let i = 0; i < compiled.xrefs.length; i++) {
        const xr = compiled.xrefs[i];
        if (xrefHasOwnPlotExclusion(xr) || (xr.clipPolygon && xr.clipPolygon.length >= 3)) return true;
      }
      return false;
    }
  }
  const blk = Object.prototype.hasOwnProperty.call(doc.blocks, ins.blockName) ? doc.blocks[ins.blockName] : undefined;
  if (!blk) return false;
  return entitiesNeedPrintedBBox(blk.entities, doc, new Set([ins.blockName]), 0);
}

function bboxInside(inner: BBox, outer: BBox): boolean {
  return (
    inner.minX >= outer.minX &&
    inner.maxX <= outer.maxX &&
    inner.minY >= outer.minY &&
    inner.maxY <= outer.maxY
  );
}

function intersectClipBoxes(clips: readonly (readonly Point2D[])[]): BBox {
  let minX = -Infinity;
  let minY = -Infinity;
  let maxX = Infinity;
  let maxY = Infinity;
  for (let i = 0; i < clips.length; i++) {
    const bb = bboxFromPoints(clips[i]);
    if (!isBBoxValid(bb)) return emptyBBox();
    if (bb.minX > minX) minX = bb.minX;
    if (bb.minY > minY) minY = bb.minY;
    if (bb.maxX < maxX) maxX = bb.maxX;
    if (bb.maxY < maxY) maxY = bb.maxY;
    if (minX > maxX || minY > maxY) return emptyBBox();
  }
  return { minX, minY, maxX, maxY };
}

function isAxisAlignedClipRect(poly: readonly Point2D[], box: BBox): boolean {
  if (poly.length !== 4) return false;
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  if (w <= 1e-9 || h <= 1e-9) return false;
  const tol = Math.max(1, w, h) * 1e-7;
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % 4];
    const onX = Math.abs(p.x - box.minX) <= tol || Math.abs(p.x - box.maxX) <= tol;
    const onY = Math.abs(p.y - box.minY) <= tol || Math.abs(p.y - box.maxY) <= tol;
    if (!onX || !onY) return false;
    area2 += p.x * q.y - q.x * p.y;
  }
  return Math.abs(Math.abs(area2) * 0.5 - w * h) <= w * h * 1e-5;
}

function survivesAllClips(entity: CadEntity, clips: readonly (readonly Point2D[])[], doc: CadDocument): boolean {
  let cur: CadEntity[] = [entity];
  for (let i = 0; i < clips.length; i++) {
    if (cur.length === 0) return false;
    cur = clipEntitiesToPolygon(cur, clips[i], doc);
  }
  return cur.length > 0;
}

/**
 * Fast exact test: true iff `entity` puts any printable ink inside the intersection of `clips` (and its own clip).
 * For large XREFs, skips non-plotted layers in O(1) and rejects out-of-clip children via local-space BBox before
 * transforming or clipping, and early-exits on the first printable hit.
 */
function anyPlottedInClips(
  entity: CadEntity,
  doc: CadDocument,
  frozen: ReadonlySet<string>,
  clips: readonly (readonly Point2D[])[],
  depth: number,
): boolean {
  if (depth > MAX_PLOT_DEPTH || !isEntityPlotted(entity, doc, frozen)) return false;

  if (entity.type === 'insert') {
    const autoWipe = `autowipe_${entity.id}`;
    const nextClips = entity.clipPolygon && entity.clipPolygon.length >= 3 ? [entity.clipPolygon, ...clips] : clips;
    const clipBox = intersectClipBoxes(nextClips);
    if (!isBBoxValid(clipBox)) return false;
    const children = resolveDynamicInsertEntities(entity, doc);
    for (let i = 0; i < children.length; i++) {
      const c = children[i];
      if (c.id === autoWipe || c.visible === false || !isEntityPlotted(c, doc, frozen)) continue;
      if (c.type === 'xref') {
        if (anyPlottedInClips(c, doc, frozen, nextClips, depth + 1)) return true;
        continue;
      }
      if (c.type !== 'xline' && c.type !== 'ray') {
        const eb = entityBBox(c, doc, depth + 1, true);
        if (!isBBoxValid(eb) || !bboxIntersects(eb, clipBox)) continue;
      }
      if (survivesAllClips(c, nextClips, doc)) return true;
    }
    return false;
  }

  if (entity.type === 'xref') {
    if (!entity.loaded || entity.entities.length === 0) return false;
    const nextClips = entity.clipPolygon && entity.clipPolygon.length >= 3 ? [entity.clipPolygon, ...clips] : clips;
    const clipBox = intersectClipBoxes(nextClips);
    if (!isBBoxValid(clipBox)) return false;
    const xdoc = xrefChildDoc(doc, entity);
    const inside = xrefChildFrozen(frozen, entity) ?? frozen;
    const m = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
    const invM = matInvert(m);
    const localClipBox = invM
      ? bboxFromPoints([
          matApply(invM, { x: clipBox.minX, y: clipBox.minY }),
          matApply(invM, { x: clipBox.maxX, y: clipBox.minY }),
          matApply(invM, { x: clipBox.maxX, y: clipBox.maxY }),
          matApply(invM, { x: clipBox.minX, y: clipBox.maxY }),
        ])
      : null;
    const singleRect = nextClips.length === 1 && isAxisAlignedClipRect(nextClips[0], clipBox);

    for (let i = 0; i < entity.entities.length; i++) {
      const child = entity.entities[i];
      if (!isEntityPlotted(child, xdoc, inside)) continue;
      if (child.type === 'xline' || child.type === 'ray') {
        if (survivesAllClips(transformEntityByMatrix(child, m), nextClips, xdoc)) return true;
        continue;
      }
      if (localClipBox) {
        const lb = entityBBox(child, xdoc, depth + 1, true);
        const isContainer = child.type === 'insert' || child.type === 'xref';
        if (isBBoxValid(lb)) {
          if (!bboxIntersects(lb, localClipBox)) {
            if (!isContainer || !someConstructionLine(child, xdoc, (cl, scope) => isEntityPlotted(cl, scope, inside))) {
              continue;
            }
          }
        } else if (!isContainer) {
          continue;
        }
      }
      const t = transformEntityByMatrix(child, m);
      if (t.type === 'insert' || t.type === 'xref') {
        if (anyPlottedInClips(t, xdoc, inside, nextClips, depth + 1)) return true;
        continue;
      }
      if (singleRect) {
        const tb = entityBBox(t, xdoc, depth + 1, true);
        if (isBBoxValid(tb) && bboxInside(tb, clipBox)) return true;
      }
      if (survivesAllClips(t, nextClips, xdoc)) return true;
    }
    return false;
  }

  return survivesAllClips(entity, clips, doc);
}

/** Bounds of the printed part of one object (already known to print itself). */
function printedBBox(entity: CadEntity, doc: CadDocument, frozen: ReadonlySet<string>, depth: number): BBox {
  // An XLINE/RAY prints, but has no extents: also inside a block or XREF it never pushes the sheet.
  if (depth > MAX_PLOT_DEPTH || entity.type === 'xline' || entity.type === 'ray') return emptyBBox();
  if (entity.type === 'insert') {
    // The automatic wipeout covers the whole block, also its non-printing contents: entityBBox leaves it out too.
    const autoWipe = `autowipe_${entity.id}`;
    let children = resolveDynamicInsertEntities(entity, doc).filter(
      (c) => c.id !== autoWipe && c.visible !== false && isEntityPlotted(c, doc, frozen),
    );
    if (children.length === 0) return emptyBBox();
    if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
      const clipBox = bboxFromPoints(entity.clipPolygon);
      const candidates: CadEntity[] = [];
      for (const c of children) {
        if (c.type === 'xline' || c.type === 'ray') {
          candidates.push(c);
        } else if (c.type === 'xref') {
          if (c.loaded) candidates.push(c);
        } else {
          const eb = entityBBox(c, doc, depth + 1, true);
          if (isBBoxValid(eb) && bboxIntersects(eb, clipBox)) candidates.push(c);
        }
      }
      children = candidates.length > 0 ? clipEntitiesToPolygon(candidates, entity.clipPolygon, doc) : [];
    }
    let bb = emptyBBox();
    for (const c of children) {
      if (c.visible === false || !isEntityPlotted(c, doc, frozen)) continue;
      const eb = printedBBox(c, doc, frozen, depth + 1);
      if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
    }
    return bb;
  }
  if (entity.type === 'xref') {
    // An unloaded reference prints nothing; a clipped one prints its clip area only when some child prints inside it.
    if (!entity.loaded) return emptyBBox();
    if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
      return anyPlottedInClips(entity, doc, frozen, [], depth)
        ? bboxFromPoints(entity.clipPolygon)
        : emptyBBox();
    }
    const xdoc = xrefChildDoc(doc, entity);
    // The host's A frozen in a viewport is not the Xref's A (`x|A`, xref-lag-i-laglisten-01).
    const inside = xrefChildFrozen(frozen, entity) ?? frozen;
    const m = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
    let bb = emptyBBox();
    for (const child of entity.entities) {
      if (child.type === 'xline' || child.type === 'ray') continue;
      if (!isEntityPlotted(child, xdoc, inside)) continue;
      const c = transformEntityByMatrix(child, m);
      const eb = printedBBox(c, xdoc, inside, depth + 1);
      if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
    }
    return bb;
  }
  return entityBBox(entity, doc, depth);
}

export interface PlotExtentsOptions {
  /** Layers frozen in the viewport being plotted. */
  frozenLayers?: Iterable<string>;
  /** Paint bounds of an object when they differ from its entity box (multiline DIMARC). */
  bounds?: (entity: CadEntity) => BBox | undefined;
}

/**
 * Extents of what a plot of these objects prints: no Plot-off (DEFPOINTS), hidden or frozen layers, no hidden
 * objects, also inside blocks (layer 0 contents take the block's layer) and XREFs (their own Plot-off layers and
 * unloaded XREFs), and no XLINE/RAY. Null when nothing prints.
 */
export function plotExtents(
  doc: CadDocument,
  entities: readonly CadEntity[] = doc.entities,
  options: PlotExtentsOptions = {},
): BBox | null {
  const frozen = lowerLayerSet(options.frozenLayers);
  // Without a Plot-off or viewport-frozen host layer, ordinary visible objects print as drawn; XREFs (and blocks
  // containing unloaded or Plot-off-layer XREFs) still go through printedBBox.
  const deep = frozen.size > 0 || hasPlotOffLayer(doc);
  let bb = emptyBBox();
  for (const e of entities) {
    if (e.type === 'xline' || e.type === 'ray') continue;
    if (!isEntityPlotted(e, doc, frozen)) continue;
    const eb =
      options.bounds?.(e) ??
      (deep || e.type === 'xref' || (e.type === 'insert' && insertNeedsPrintedBBox(e, doc))
        ? printedBBox(e, doc, frozen, 0)
        : entityExtentsBBox(e, doc));
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return isBBoxValid(bb) ? bb : null;
}

/** True when any of these objects puts ink on the paper (an XLINE or RAY counts, also one in a block or XREF). */
export function plotsAnything(doc: CadDocument, entities: readonly CadEntity[] = doc.entities, frozenLayers?: Iterable<string>): boolean {
  if (plotExtents(doc, entities, { frozenLayers })) return true;
  const frozen = lowerLayerSet(frozenLayers);
  return entities.some((e) => {
    if (e.type === 'xline' || e.type === 'ray') return isEntityPlotted(e, doc, frozen);
    if (e.type !== 'insert' && e.type !== 'xref') return false;
    if (!isEntityPlotted(e, doc, frozen)) return false;
    if (e.type === 'xref' && !e.loaded) return false;
    // Clipped references already had their construction lines tested against the clip by plotExtents/printedBBox.
    if (e.clipPolygon && e.clipPolygon.length >= 3) return false;
    const inside = e.type === 'xref' ? (xrefChildFrozen(frozen, e) ?? frozen) : frozen;
    return someConstructionLine(e, doc, (c, scope) => isEntityPlotted(c, scope, inside));
  });
}

/**
 * The sheet has objects, but none of them prints: every one is on a Plot-off, hidden or frozen layer or hidden.
 * Then the PDF would be an empty sheet. An empty drawing (no objects at all) is not this case.
 * Without a layout it is the model plot (Plot without a sheet, tiled print).
 */
export function sheetPrintsNothing(
  doc: CadDocument,
  layout?: Pick<LayoutConfig, 'viewports' | 'paperEntities' | 'tiledPrint'>,
  plotArea?: PlotAreaChoice,
): boolean {
  const paper = layout && !layout.tiledPrint ? layout.paperEntities ?? [] : [];
  if (doc.entities.length === 0 && paper.length === 0) return false;
  if (paper.length > 0 && plotsAnything(doc, paper)) return false;
  const vps = layout && !layout.tiledPrint ? layout.viewports ?? [] : [];
  if (vps.length > 0) {
    return !vps.some((vp) => {
      const vpDoc = viewportDocument(doc, vp);
      return plotsAnything(vpDoc, vpDoc.entities, vp.frozenLayers);
    });
  }
  const { doc: areaDoc, windowBox } = resolvePlotArea(doc, plotArea);
  if (!plotsAnything(areaDoc)) return true;
  if (!windowBox) return false;
  // Window plot: at least one printable entity must intersect the picked window (XLINE/RAY count as unbounded).
  const frozen = new Set<string>();
  return !areaDoc.entities.some((e) => {
    if (!isEntityPlotted(e, areaDoc, frozen)) return false;
    if (e.type === 'xline' || e.type === 'ray') return true;
    if (
      (e.type === 'insert' || (e.type === 'xref' && e.loaded)) &&
      !(e.clipPolygon && e.clipPolygon.length >= 3) &&
      someConstructionLine(e, areaDoc, (c, scope) => isEntityPlotted(c, scope, frozen))
    ) {
      return true;
    }
    const eb = printedBBox(e, areaDoc, frozen, 0);
    return isBBoxValid(eb) && eb.maxX >= windowBox.minX && eb.minX <= windowBox.maxX && eb.maxY >= windowBox.minY && eb.minY <= windowBox.maxY;
  });
}

/** Shown instead of writing an empty PDF: why nothing prints, and what to do. */
const NOTHING_TO_PRINT =
  'Nothing on this sheet prints: every object is on a layer with Plot turned off (such as DEFPOINTS), on a hidden or frozen layer, or is hidden. In Layers, turn on Plot for the layer with your drawing and show the layer. Show All brings back hidden objects.';

export function nothingToPrintText(lang: AppLanguage): string {
  return trUi(NOTHING_TO_PRINT, lang);
}

/** The same as a history line ("PLOT: Nothing on this sheet prints …"), shown in the UI language also after a switch. */
export function nothingToPrintLine(cmd: 'PLOT' | 'PUBLISH' | 'EXPORTALLPDF' | 'ETRANSMIT'): string {
  return historyLine('{cmd}: {guidance}', { cmd, guidance: historyPart(NOTHING_TO_PRINT) });
}

/** Export All as PDF picks drawings, not one sheet: the same reason and next step, worded for the selected drawings. */
export function nothingToPrintInDrawingsText(lang: AppLanguage): string {
  return trUi(
    'Nothing in the selected drawings prints: every object is on a layer with Plot turned off (such as DEFPOINTS), on a hidden or frozen layer, or is hidden. In Layers, turn on Plot for the layer with your drawing and show the layer. Show All brings back hidden objects.',
    lang,
  );
}

/** The button that leads to the fix. */
export function openLayersLabel(lang: AppLanguage): string {
  return trUi('Open Layers', lang);
}

/** Batch Export: one sheet of several printed nothing and was left out of the file. */
export function sheetLeftOutText(name: string, lang: AppLanguage): string {
  return trFmt('{name}: nothing on this sheet prints, so it was left out.', { name }, lang);
}

/**
 * Export All as PDF and Publish PDF, before the export: Desk2D's untouched default sheets that are not printed and why
 * (pdf-alle-ark-01). Nothing is drawn or set up on them, so they would only print the model a second time.
 */
export function untouchedSheetsLeftOutText(count: number, lang: AppLanguage): string {
  return count === 1
    ? trUi('1 untouched default sheet is left out: nothing is drawn or set up on it, so it would only print the model again.', lang)
    : trFmt('{count} untouched default sheets are left out: nothing is drawn or set up on them, so they would only print the model again.', { count }, lang);
}

/** Export All as PDF, before the export: the sheets that are left out because nothing on them prints. */
export function sheetsPrintNothingText(names: readonly string[], lang: AppLanguage): string {
  return trFmt('Left out because nothing on them prints: {names}', { names: names.join(', ') }, lang);
}

/** Before a PDF of several sheets: some pages print in black and white and the others in colour (ark-sorthvid-standard). */
export function mixedMonochromeText(bw: number, count: number, where: 'batch' | 'publish', lang: AppLanguage): string {
  return where === 'batch'
    ? trFmt('{bw} of {count} pages print in black and white and the others in colour, as each sheet is set up. Untick “Also use each sheet\'s own colour and title block” to print them all the same way.', { bw, count }, lang)
    : trFmt('{bw} of {count} sheets print in black and white and the others in colour. Change it per sheet with “Black & white” under Page setup.', { bw, count }, lang);
}

/** Send as ZIP: the package was written without its PDF. */
export function noPackagePdfText(lang: AppLanguage): string {
  return trUi('No PDF was added to the package.', lang);
}

/**
 * Box of a point's whole mark when PDSIZE is absolute: the mark is printed at the scale of the sheet.
 * Relative marks have a size on paper and are kept clear by the plot margin. Undefined for anything else.
 */
export function pointMarkBBox(e: CadEntity, doc: CadDocument): ReturnType<typeof emptyBBox> | undefined {
  if (e.type !== 'point' || !(doc.settings.pdsize > 0)) return undefined;
  const shape = pointMarkerShape(doc.settings.pdmode);
  const r = shape ? doc.settings.pdsize * pointMarkerReach(shape) : 0;
  const { x, y } = e.position;
  return { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r };
}

/**
 * Extents of what a model window prints (plotExtents): no Plot-off, hidden or frozen layers, no XLINE/RAY.
 * Points with an absolute PDSIZE count with their whole mark.
 * The PDF centres a fixed-scale sheet on this box, and the PDF dialog checks it against the sheet.
 */
export function modelPlotExtents(doc: CadDocument, frozenLayers: readonly string[] = []): ReturnType<typeof emptyBBox> | null {
  return plotExtents(doc, doc.entities, { frozenLayers, bounds: (e) => pointMarkBBox(e, doc) });
}
