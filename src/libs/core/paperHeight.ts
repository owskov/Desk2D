import type { CadDocument, CadEntity, PaperViewport } from './types';
import { resolveDimStyle } from './entityOps';
import { computeViewportModelTransform, docUnitToMm, fitPlotViewport } from './paperSheet';
import { plotExtents } from './plotExtents';
import { viewportDocument } from './xrefLayerTable';
import { bboxCenter, bboxSize } from '@geom/index';

export const PAPER_HEIGHT_APP = 'DESK2D_HEIGHT_1';
export function validPaperHeight(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 10000;
}

export function acceptsPaperHeight(e: CadEntity): boolean {
  return e.type === 'text' || e.type === 'mtext' || e.type === 'dimension' || e.type === 'leader' || e.type === 'table';
}

export function readPaperHeight(e: CadEntity, value: unknown): void {
  if (typeof value !== 'string' || value.length > 32 || !/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return;
  const h = Number(value);
  if (validPaperHeight(h) && acceptsPaperHeight(e)) e.paperHeightMm = h;
}

// Remember an explicit choice while editing a sheet. No selection is written into old projects.
const lastView = new WeakMap<PaperViewport[], string>();
export function editedView(views: PaperViewport[], id: string): PaperViewport[] {
  lastView.set(views, id);
  return views;
}

export function viewTransform(doc: CadDocument, vp: PaperViewport) {
  const box = vp.scale > 0 ? null : plotExtents(doc, doc.entities, { frozenLayers: vp.frozenLayers });
  return computeViewportModelTransform(vp, doc.settings.units, box && { size: bboxSize(box), center: bboxCenter(box) });
}

export function mainViewRatio(doc: CadDocument): number {
  const sheet = doc.layouts.find(l => l.id === doc.activeSpace) ??
    doc.layouts.find(l => l.viewports?.length && lastView.has(l.viewports)) ??
    doc.layouts.find(l => l.viewports?.length) ?? doc.layouts[0];
  const views = sheet?.viewports;
  if (views?.length) {
    const chosen = views.find(v => v.id === lastView.get(views)) ??
      views.reduce((a,b) => a.width*a.height >= b.width*b.height ? a : b);
    const vp = fitPlotViewport(sheet, chosen);
    return viewTransform(viewportDocument(doc,vp), vp).paperMmPerModelUnit;
  }
  return docUnitToMm(doc.settings.units) / (sheet?.scale || doc.settings.annotativeScale || 1);
}

/** Produce ordinary geometry for a renderer or a reader which knows nothing about paper heights. */
export function atPaperHeight(doc: CadDocument, e: CadEntity, ratio: number): CadEntity {
  if (!validPaperHeight(e.paperHeightMm) || !(ratio > 0)) return e;
  const h = e.paperHeightMm / ratio;
  if (!Number.isFinite(h) || h <= 0) return e;
  switch (e.type) {
    case 'text': case 'mtext':
      return { ...e, height: h, annotative: undefined };
    case 'dimension': {
      const base = resolveDimStyle(e, doc).textHeight;
      return base > 0 ? { ...e, dimScale: h / base, annotative: undefined } : e;
    }
    case 'leader':
      return { ...e, textHeight: h, arrowSize: e.textHeight > 0 ? (e.arrowSize ?? doc.dimStyle.arrowSize) * h / e.textHeight : h };
    case 'table':
      return { ...e, textHeight: h };
    default: return e;
  }
}

export function setPaperHeight(doc: CadDocument, e: CadEntity, mm?: number, ratio?: number): CadEntity {
  if (!acceptsPaperHeight(e)) return e;
  if (mm === undefined) {
    if (e.paperHeightMm === undefined) return e;
    const { paperHeightMm, ...plain } = e;
    return plain;
  }
  return validPaperHeight(mm) ? atPaperHeight(doc, { ...e, paperHeightMm: mm }, ratio ?? mainViewRatio(doc)) : e;
}

// Share unmodified arrays and objects, including in large drawings with just a handful of notes.
function mapNotes(doc: CadDocument, items: CadEntity[], ratio: number): CadEntity[] {
  let copy: CadEntity[] | undefined;
  for (let i=0; i<items.length; i++) {
    const e = items[i];
    let next = e;
    if (e.type === 'xref') {
      const children = mapNotes(doc, e.entities, ratio * (Math.abs(e.scaleY) || 1));
      if (children !== e.entities) next = { ...e, entities: children };
    } else if (e.paperHeightMm !== undefined) {
      next = atPaperHeight(doc, e, ratio);
    }
    if (next !== e) (copy ??= items.slice())[i] = next;
  }
  return copy ?? items;
}

// A block can be inserted at several sizes in one view. Reapply the cap height after the block transform.
const sheetRatio = new WeakMap<CadDocument, number>();
export function paperBlockChild(doc: CadDocument, child: CadEntity): CadEntity {
  if (!child.paperHeightMm) return child;
  const ratio = sheetRatio.get(doc);
  return ratio ? atPaperHeight(doc, child, ratio) : child;
}

function projectNotes(doc: CadDocument, ratio: number): CadDocument {
  const entities = mapNotes(doc, doc.entities, ratio);
  let blocks = doc.blocks;
  for (const [key, block] of Object.entries(doc.blocks)) {
    const children = mapNotes(doc, block.entities, ratio);
    if (children === block.entities) continue;
    if (blocks === doc.blocks) blocks = { ...doc.blocks };
    blocks[key] = { ...block, entities: children };
  }
  return entities === doc.entities && blocks === doc.blocks ? doc : { ...doc, entities, blocks };
}

const cache = new WeakMap<CadDocument, Map<number, CadDocument>>();
export function forPaper(doc: CadDocument, ratio: number): CadDocument {
  let views = cache.get(doc);
  const hit = views?.get(ratio);
  if (hit) return hit;
  const out = projectNotes(doc, ratio);
  if (!views) cache.set(doc, views = new Map());
  if (views.size >= 8) views.clear();
  if (out !== doc) sheetRatio.set(out, ratio);
  views.set(ratio, out);
  return out;
}

function hasNotes(items: CadEntity[]): boolean {
  return items.some(e => validPaperHeight(e.paperHeightMm) || (e.type === 'xref' && hasNotes(e.entities)));
}

export function hasPaperHeight(doc: CadDocument): boolean {
  return hasNotes(doc.entities) || Object.values(doc.blocks).some(b => hasNotes(b.entities));
}

export function withModelSizes(doc: CadDocument): CadDocument {
  // Writers can also receive mutable documents from scripts. Do not reuse a screen projection.
  return hasPaperHeight(doc) ? projectNotes(doc, mainViewRatio(doc)) : doc;
}
