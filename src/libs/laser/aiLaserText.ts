/**
 * ailaser-gravyrtekst-01: AI → Laser Studio keeps engraving text and never deletes what it does not name
 * (finde-ux-20261225-0422 K1: the texts on GRAVURE vanished, »100 % laser-ready«, and Apply deleted them).
 *
 * Kept apart from `aiToLaser.ts` (which other work changes) and wrapped around `prepareAiForLaser`:
 * 1. Text on an engraving layer (TEXT, MTEXT, arc text, block fields) becomes single-line strokes, drawn as ENGRAVETEXT
 *    draws them (polylines of the stroke font). The strokes travel on a layer of their own whose role is ENGRAVE, so
 *    they can never land on CUT or SCORE, whatever the source layer's colour or contents.
 * 2. Everything else the studio does not use is listed by kind and layer (`text.leftOut`) and stays in the drawing on
 *    Apply (`applyAiLaserKeepingLeftOut`): Apply only removes what went into the laser file.
 */
import { withoutIsoIllustrations } from '@core/cutGeometry';
import type { BBox, Point2D } from '@geom/index';
import {
  arctextGlyphs,
  createId,
  entityBBox,
  entityToPrimitives,
  explodeEntity,
  getLayer,
  hasRichMTextCodes,
  layoutStrokeTextSegments,
  missingStrokeFontGlyphs,
  mmPerUnit,
  richMTextToPlain,
  type CadDocument,
  type CadEntity,
  type PolylineEntity,
  type StrokeFontFamily,
} from '@core/index';
import { trFmt, type AppLanguage } from '@core/i18n';
import { evaluateFieldText } from '../scripting/fieldsAndFormulas';
import {
  applyAiLaserToDocument,
  prepareAiForLaser,
  skipLaserLayer,
  type AiLaserOptions,
  type AiLaserPreviewPath,
  type AiLaserProgress,
  type AiLaserResult,
  type AiLaserRole,
} from './aiToLaser';
import { classifyLayerAutoRole } from './layerRoles';

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

export type AiLaserLeftOutKind = 'text' | 'dimension' | 'hatch' | 'image' | 'block' | 'ignored' | 'hidden' | 'other';
/** Display order of the left-out lines. */
export const AI_LASER_LEFT_OUT_KINDS: readonly AiLaserLeftOutKind[] = ['text', 'dimension', 'block', 'hatch', 'image', 'ignored', 'hidden', 'other'];

export interface AiLaserLeftOutSpot {
  /** Centre, in the preview's mm frame (the same as `preview.before`). */
  at: Point2D;
  bbox: BBox;
}

export interface AiLaserLeftOutGroup {
  kind: AiLaserLeftOutKind;
  count: number;
  /** Source layers, each once, in drawing order. */
  layers: string[];
  /** Where they are (at most `MAX_SPOTS`). */
  spots: AiLaserLeftOutSpot[];
  /** `text` only: the layers that hold nothing but text (the »Engrave« click sets these to ENGRAVE). */
  textOnlyLayers?: string[];
  /** `text` only: characters the single-line font cannot draw (those texts are left out, never half engraved). */
  missingChars?: string[];
}

export interface AiLaserTextInfo {
  /** Texts turned into engraving strokes. */
  engravedTexts: number;
  engravedStrokes: number;
  leftOut: AiLaserLeftOutGroup[];
  leftOutCount: number;
  /** Ids of top-level objects that stay in the drawing on Apply. */
  keepIds: string[];
  /** Left-out parts of a block whose other parts went into the laser file: kept as loose objects (drawing units). */
  keepLoose: CadEntity[];
}

export type AiLaserTextResult = AiLaserResult & { text?: AiLaserTextInfo };

export interface AiLaserTextOptions extends AiLaserOptions {
  /** Layers whose texts are engraved even though the layer is not an engraving layer (the »Engrave« click). */
  engraveTextLayers?: string[];
}

/** The layer the engraving strokes travel on through the pipeline. `<` and `>` cannot occur in a DXF layer name. */
export const AI_LASER_TEXT_LAYER = '<ENGRAVE-TEXT>';
const MAX_SPOTS = 200;
/** Left-out objects drawn in Before (a drawing full of notes must not double the preview). */
const MAX_DRAWN = 1500;
const VECTOR_TYPES = new Set(['line', 'arc', 'circle', 'polyline', 'ellipse', 'spline']);
const TEXT_TYPES = new Set(['text', 'mtext', 'arctext']);

// ---------------------------------------------------------------------------------------------
// Text → single-line strokes (as ENGRAVETEXT with output »polylines«)
// ---------------------------------------------------------------------------------------------

function strokeFontOf(e: CadEntity, doc: CadDocument): StrokeFontFamily {
  const name = (e as { styleName?: string }).styleName;
  const style = name ? doc.textStyles?.find((s) => s.name.toUpperCase() === name.toUpperCase()) : undefined;
  return style?.strokeFont && style.strokeFont !== 'none' ? style.strokeFont : 'simplex';
}

function widthFactorOf(e: CadEntity, doc: CadDocument): number {
  const own = (e as { widthFactor?: number }).widthFactor;
  if (own && own > 0) return own;
  const name = (e as { styleName?: string }).styleName;
  const style = name ? doc.textStyles?.find((s) => s.name.toUpperCase() === name.toUpperCase()) : undefined;
  return style?.widthFactor && style.widthFactor > 0 ? style.widthFactor : 1;
}

/** The text as it is shown (fields evaluated, MTEXT codes removed), one entry per line. */
function shownLines(e: CadEntity, doc: CadDocument): string[] {
  if (e.type === 'text') return [evaluateFieldText(e.fieldExpr || e.text, doc, e, { space: 'model' })];
  if (e.type === 'mtext') {
    const raw = evaluateFieldText(e.fieldExpr || e.text, doc, e, { space: 'model' }).replace(/\\P/g, '\n');
    return (hasRichMTextCodes(raw) ? richMTextToPlain(raw) : raw).split('\n');
  }
  if (e.type === 'arctext') return [evaluateFieldText(e.text, doc, e, { space: 'model' })];
  return [];
}

/**
 * Single-line strokes of a TEXT / MTEXT / arc text in drawing coordinates. A text with a character the font cannot
 * draw gets no strokes (`missing` names the characters), so it is never engraved with letters missing.
 */
export function engraveTextStrokes(e: CadEntity, doc: CadDocument): { strokes: Point2D[][]; missing: string[] } {
  const font = strokeFontOf(e, doc);
  const lines = shownLines(e, doc);
  const missing = missingStrokeFontGlyphs(lines.join(' '), font);
  if (missing.length > 0 || lines.every((l) => !l.trim())) return { strokes: [], missing };
  const out: Point2D[][] = [];
  if (e.type === 'text') {
    const align = e.align === 'center' || e.align === 'right' ? e.align : 'left';
    out.push(...layoutStrokeTextSegments(lines[0], e.position, e.height, e.rotation, font, widthFactorOf(e, doc), align));
  } else if (e.type === 'mtext') {
    // Same layout as the drawing and SVG export: the position is the top left, the first baseline one height below.
    const lh = e.height * (e.lineSpacing || 1.35);
    const c = Math.cos(e.rotation);
    const s = Math.sin(e.rotation);
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      const dy = -(e.height + i * lh);
      const at = { x: e.position.x - dy * s, y: e.position.y + dy * c };
      out.push(...layoutStrokeTextSegments(line, at, e.height, e.rotation, font, widthFactorOf(e, doc), 'left'));
    });
  } else if (e.type === 'arctext') {
    for (const g of arctextGlyphs(e, lines[0])) out.push(...layoutStrokeTextSegments(g.char, g.pos, e.height, g.rotation, font, 1, 'center'));
  }
  return { strokes: out.filter((st) => st.length >= 2), missing: [] };
}

// ---------------------------------------------------------------------------------------------
// The pipeline's view of the drawing (same flattening and role rules as step 1–2 of `prepareAiForLaser`)
// ---------------------------------------------------------------------------------------------

interface Item {
  entity: CadEntity;
  /** The top-level object it comes from. */
  top: CadEntity;
  sourceLayer: string;
  layerVisible: boolean;
  childLayerVisible: boolean;
  parentLayer?: string;
  parentExcluded?: boolean;
  hiddenByNestedInsert?: boolean;
  nestedOverrideRole?: AiLaserRole;
}

interface LayerStat {
  visible: boolean;
  color: string;
  entityCount: number;
  vectorCount: number;
  textCount: number;
  colors: Map<string, number>;
}

function flatten(doc: CadDocument, scope: ReadonlySet<string> | null | undefined, options: AiLaserOptions) {
  const items: Item[] = [];
  const stats = new Map<string, LayerStat>();
  const touch = (name: string): LayerStat => {
    let st = stats.get(name);
    if (!st) {
      const l = getLayer(doc, name);
      st = { visible: l ? l.visible && !l.frozen : true, color: l?.color ?? '#e6edf3', entityCount: 0, vectorCount: 0, textCount: 0, colors: new Map() };
      stats.set(name, st);
    }
    return st;
  };
  const push = (e: CadEntity, it: Omit<Item, 'entity'>) => {
    if (e.visible === false) return;
    if (e.type === 'region') {
      for (const loop of e.loops) if (loop.length >= 3) count(e, it.sourceLayer, true);
      items.push({ ...it, entity: e });
      return;
    }
    count(e, it.sourceLayer, VECTOR_TYPES.has(e.type));
    items.push({ ...it, entity: e });
  };
  const count = (e: CadEntity, layer: string, vector: boolean) => {
    const st = touch(layer);
    st.entityCount++;
    const col = e.color && e.color !== 'BYLAYER' ? e.color : st.color;
    st.colors.set(col, (st.colors.get(col) ?? 0) + 1);
    if (vector) st.vectorCount++;
    else st.textCount++;
  };
  const nested = (root: string) => {
    const hiddenKeys = new Set<string>();
    const overrideByDepth = new Map<number, Map<AiLaserRole, Set<string>>>();
    const visit = (bName: string, depth: number, anc: Set<string>) => {
      if (depth > 12 || anc.has(bName)) return;
      const blk = doc.blocks[bName];
      if (!blk) return;
      const next = new Set(anc).add(bName);
      blk.entities.forEach((be, ei) => {
        if (be.type !== 'insert' || be.visible === false) return;
        if (be.layer !== '0') {
          const bl = getLayer(doc, be.layer);
          const ov = options.layerRoles[be.layer];
          touch(be.layer);
          const key = `${bName}\0${ei}`;
          if (skipLaserLayer(bl, ov, options)) hiddenKeys.add(key);
          else if (ov && ov !== 'auto') {
            const m = overrideByDepth.get(depth) ?? new Map<AiLaserRole, Set<string>>();
            overrideByDepth.set(depth, m);
            const s = m.get(ov) ?? new Set<string>();
            m.set(ov, s);
            s.add(key);
          }
        }
        visit(be.blockName, depth + 1, next);
      });
    };
    visit(root, 1, new Set());
    return { hiddenKeys, overrideByDepth };
  };
  const flagged = (keys: ReadonlySet<string>): CadDocument => {
    const blocks: typeof doc.blocks = {};
    for (const [bName, blk] of Object.entries(doc.blocks)) {
      let changed = false;
      const ents = blk.entities.map((be, ei) => {
        if (be.type === 'insert' && be.visible !== false && keys.has(`${bName}\0${ei}`)) {
          changed = true;
          return { ...be, visible: false };
        }
        return be;
      });
      blocks[bName] = changed ? { ...blk, entities: ents } : blk;
    }
    return { ...doc, blocks };
  };

  /** Top-level objects the pipeline explodes, and those it could not (kept whole). */
  const exploded = new Set<CadEntity>();
  for (const e of doc.entities) {
    if (scope && !scope.has(e.id)) continue;
    if (e.visible === false) continue;
    const l = getLayer(doc, e.layer);
    const lVis = l ? l.visible && !l.frozen : true;
    if (e.type === 'insert') {
      try {
        const kids = explodeEntity(e, doc);
        if (kids && kids.length > 0) {
          if (!lVis || l?.printable === false || e.layer !== '0') touch(e.layer);
          const { hiddenKeys, overrideByDepth } = nested(e.blockName);
          const vis = hiddenKeys.size > 0 ? explodeEntity(e, flagged(hiddenKeys)) : null;
          const childOv: Array<AiLaserRole | undefined> = new Array(kids.length).fill(undefined);
          for (const d of [...overrideByDepth.keys()].sort((a, b) => a - b)) {
            for (const [role, keys] of overrideByDepth.get(d)!.entries()) {
              const ov = explodeEntity(e, flagged(keys));
              if (!ov || ov.length !== kids.length) continue;
              for (let i = 0; i < kids.length; i++) if (ov[i].visible === false && kids[i].visible !== false) childOv[i] = role;
            }
          }
          const parentExcluded = skipLaserLayer(l, options.layerRoles[e.layer], options);
          kids.forEach((child, i) => {
            const childLayer = child.layer === '0' ? e.layer : child.layer;
            const cl = getLayer(doc, childLayer);
            const own = cl ? cl.visible && !cl.frozen : true;
            const nestedHidden = vis && vis.length === kids.length ? vis[i].visible === false && child.visible !== false : false;
            push(child, {
              top: e,
              sourceLayer: childLayer,
              layerVisible: lVis && !nestedHidden && own,
              childLayerVisible: own,
              parentLayer: e.layer,
              parentExcluded,
              hiddenByNestedInsert: nestedHidden,
              nestedOverrideRole: childOv[i],
            });
          });
          exploded.add(e);
          continue;
        }
      } catch {
        /* kept whole, as the pipeline does */
      }
    }
    push(e, { top: e, sourceLayer: e.layer, layerVisible: lVis, childLayerVisible: lVis });
  }

  const roleOf = new Map<string, AiLaserRole>();
  const textOnly = new Set<string>();
  for (const [name, st] of stats.entries()) {
    let dom = st.color;
    let best = 0;
    for (const [col, n] of st.colors.entries()) {
      if (n > best) {
        best = n;
        dom = col;
      }
    }
    const only = st.entityCount > 0 && st.vectorCount === 0 && st.textCount > 0;
    if (only) textOnly.add(name);
    const ov = options.layerRoles[name];
    const auto = getLayer(doc, name)?.printable === false ? 'ignore' : classifyLayerAutoRole(name, st.visible, dom, only, options);
    roleOf.set(name, ov && ov !== 'auto' ? ov : auto);
  }

  const resolve = (it: Item, layerRole: (name: string) => AiLaserRole): AiLaserRole => {
    if (it.hiddenByNestedInsert) return 'ignore';
    const parentOv = it.parentLayer ? options.layerRoles[it.parentLayer] : undefined;
    if (it.parentExcluded) return 'ignore';
    const childOv = options.layerRoles[it.sourceLayer];
    if (childOv === 'ignore') return 'ignore';
    if (options.ignoreHiddenLayers && !it.childLayerVisible && (!childOv || childOv === 'auto')) return 'ignore';
    const childRole = layerRole(it.sourceLayer);
    if (childRole === 'ignore') return 'ignore';
    if (childOv && childOv !== 'auto') return childOv;
    const anc = it.nestedOverrideRole ?? (parentOv && parentOv !== 'auto' ? parentOv : undefined);
    if (anc && anc !== 'cut' && childRole === 'cut') return anc;
    return childRole;
  };

  return { items, roleOf, textOnly, exploded, resolve };
}

// ---------------------------------------------------------------------------------------------
// Prepare
// ---------------------------------------------------------------------------------------------

function kindOf(e: CadEntity): AiLaserLeftOutKind {
  if (TEXT_TYPES.has(e.type)) return 'text';
  if (e.type === 'dimension' || e.type === 'leader' || e.type === 'tolerance') return 'dimension';
  if (e.type === 'hatch' || e.type === 'gradient') return 'hatch';
  if (e.type === 'image' || e.type === 'pdfunderlay' || e.type === 'wipeout') return 'image';
  if (e.type === 'insert' || e.type === 'xref') return 'block';
  return 'other';
}

const isVector = (e: CadEntity) => VECTOR_TYPES.has(e.type) || e.type === 'region';

/**
 * `prepareAiForLaser` plus engraving text and the list of what is left out. Use it wherever the studio runs; the
 * result is an ordinary `AiLaserResult` with `text` added.
 */
export function prepareAiForLaserWithText(
  doc: CadDocument,
  options: AiLaserTextOptions,
  scopeIds?: ReadonlySet<string> | null,
  lang: AppLanguage = 'en',
  onProgress?: (p: AiLaserProgress) => void,
): AiLaserTextResult {
  // Exclude projections before text becomes fresh polylines without member IDs.
  doc = withoutIsoIllustrations(doc);
  const view = flatten(doc, scopeIds, options);
  const takeLayers = new Set(options.engraveTextLayers ?? []);
  // A layer that holds only text is ignored by Auto, unless its name says engraving (GRAVERING, ENGRAVE …).
  const textRole = (name: string): AiLaserRole => {
    const r = view.roleOf.get(name) ?? 'cut';
    const ov = options.layerRoles[name];
    if (r === 'ignore' && view.textOnly.has(name) && (!ov || ov === 'auto')) {
      const l = getLayer(doc, name);
      if (l?.printable === false) return 'ignore';
      const visible = l ? l.visible && !l.frozen : true;
      if (classifyLayerAutoRole(name, visible, undefined, false, options) === 'engrave') return 'engrave';
    }
    return r;
  };
  const hidden = (it: Item, role: AiLaserRole) => role === 'ignore' && (it.hiddenByNestedInsert || !it.layerVisible);
  // A text-only choice must never bypass Plot or an ignored enclosing INSERT.
  const excluded = (it: Item) =>
    skipLaserLayer(getLayer(doc, it.sourceLayer), options.layerRoles[it.sourceLayer], options) ||
    it.parentExcluded;

  const strokes: PolylineEntity[] = [];
  const converted = new Set<CadEntity>();
  const missingChars = new Map<CadEntity, string[]>();
  let engravedTexts = 0;
  for (const it of view.items) {
    if (!TEXT_TYPES.has(it.entity.type)) continue;
    const role = view.resolve(it, textRole);
    if (hidden(it, role) || excluded(it)) continue;
    if (role !== 'engrave' && !takeLayers.has(it.sourceLayer)) continue;
    const { strokes: st, missing } = engraveTextStrokes(it.entity, doc);
    if (st.length === 0) {
      if (missing.length > 0) missingChars.set(it.entity, missing);
      continue;
    }
    converted.add(it.entity);
    engravedTexts++;
    for (const pts of st) {
      strokes.push({
        id: createId(),
        type: 'polyline',
        layer: AI_LASER_TEXT_LAYER,
        color: it.entity.color,
        colorAci: it.entity.colorAci,
        linetype: 'CONTINUOUS',
        lineweight: -1,
        ltscale: 1,
        visible: true,
        engravingStroke: true,
        vertices: pts.map((p) => ({ x: p.x, y: p.y })),
        closed: false,
      });
    }
  }

  const runDoc: CadDocument = strokes.length ? { ...doc, entities: [...doc.entities, ...strokes] } : doc;
  const runOptions: AiLaserOptions = strokes.length ? { ...options, layerRoles: { ...options.layerRoles, [AI_LASER_TEXT_LAYER]: 'engrave' } } : options;
  const runScope = scopeIds && strokes.length ? new Set([...scopeIds, ...strokes.map((s) => s.id)]) : scopeIds;
  const res = prepareAiForLaser(runDoc, runOptions, runScope, lang, onProgress) as AiLaserTextResult;
  res.options = options;
  // A text-only layer whose name says engraving is engraved, so the layer list says ENGRAVE for it, not IGNORE.
  res.layers = res.layers
    .filter((l) => l.name !== AI_LASER_TEXT_LAYER)
    .map((l) => {
      const ov = options.layerRoles[l.name];
      if ((ov && ov !== 'auto') || l.autoRole !== 'ignore' || textRole(l.name) !== 'engrave') return l;
      return { ...l, autoRole: 'engrave', effectiveRole: 'engrave' };
    });

  // ── What is left out ──────────────────────────────────────────────────────────────────────
  const byTop = new Map<CadEntity, Item[]>();
  for (const it of view.items) {
    const list = byTop.get(it.top);
    if (list) list.push(it);
    else byTop.set(it.top, [it]);
  }
  const groups = new Map<AiLaserLeftOutKind, AiLaserLeftOutGroup>();
  const frame = previewFrame(doc, view, textRole, strokes, res);
  const extraBefore: AiLaserPreviewPath[] = [];
  const add = (kind: AiLaserLeftOutKind, e: CadEntity, layer: string, drawn: boolean) => {
    let g = groups.get(kind);
    if (!g) {
      g = { kind, count: 0, layers: [], spots: [] };
      groups.set(kind, g);
    }
    g.count++;
    if (!g.layers.includes(layer)) g.layers.push(layer);
    const miss = missingChars.get(e);
    if (miss) g.missingChars = [...new Set([...(g.missingChars ?? []), ...miss])];
    if (kind === 'text' && view.textOnly.has(layer)) {
      g.textOnlyLayers = g.textOnlyLayers ?? [];
      if (!g.textOnlyLayers.includes(layer)) g.textOnlyLayers.push(layer);
    }
    let bb: BBox | null = null;
    try {
      bb = entityBBox(e, doc);
    } catch {
      bb = null;
    }
    // A text is drawn in Before with the stroke font, which is wider than the generic text box: »Show« must frame
    // what the user sees, so measure the same strokes when there are any.
    if (TEXT_TYPES.has(e.type)) {
      let sb: BBox | null = null;
      for (const s of engraveTextStrokes(e, doc).strokes) {
        for (const p of s) {
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
          sb = sb
            ? { minX: Math.min(sb.minX, p.x), minY: Math.min(sb.minY, p.y), maxX: Math.max(sb.maxX, p.x), maxY: Math.max(sb.maxY, p.y) }
            : { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
        }
      }
      if (sb) bb = sb;
    }
    if (bb && Number.isFinite(bb.minX) && Number.isFinite(bb.maxX)) {
      const a = frame.map({ x: bb.minX, y: bb.minY });
      const b = frame.map({ x: bb.maxX, y: bb.maxY });
      const box = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
      if (g.spots.length < MAX_SPOTS) g.spots.push({ at: { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }, bbox: box });
      if (res.preview.bbox) {
        const p = res.preview.bbox;
        res.preview.bbox = { minX: Math.min(p.minX, box.minX), minY: Math.min(p.minY, box.minY), maxX: Math.max(p.maxX, box.maxX), maxY: Math.max(p.maxY, box.maxY) };
      } else res.preview.bbox = box;
    }
    // Vector objects are already drawn in Before (dashed grey when ignored); draw the others there too.
    if (!drawn) extraBeforeFor(e);
  };
  const keepIds: string[] = [];
  const keepLoose: CadEntity[] = [];
  const role = (it: Item) => view.resolve(it, textRole);
  const used = (it: Item) => (isVector(it.entity) ? role(it) !== 'ignore' : converted.has(it.entity));
  const kindFor = (it: Item): AiLaserLeftOutKind => {
    const r = role(it);
    if (hidden(it, r)) return 'hidden';
    if (isVector(it.entity) || (r === 'ignore' && getLayer(doc, it.sourceLayer)?.printable === false)) return 'ignored';
    return kindOf(it.entity);
  };
  for (const e of doc.entities) {
    if (scopeIds && !scopeIds.has(e.id)) continue;
    if (e.visible === false) {
      add('hidden', e, e.layer, true);
      keepIds.push(e.id);
      continue;
    }
    const its = byTop.get(e) ?? [];
    if (view.exploded.has(e)) {
      const usedKids = its.filter(used);
      if (usedKids.length === 0) {
        const allHidden = its.length > 0 && its.every((it) => kindFor(it) === 'hidden');
        add(allHidden ? 'hidden' : 'block', e, e.layer, true);
        if (!allHidden) for (const it of its) if (!isVector(it.entity)) extraBeforeFor(it.entity);
        keepIds.push(e.id);
        continue;
      }
      for (const it of its) {
        if (used(it)) continue;
        add(kindFor(it), it.entity, it.sourceLayer, isVector(it.entity));
        keepLoose.push({ ...it.entity, id: createId() });
      }
      continue;
    }
    const it = its[0];
    if (!it || used(it)) continue;
    add(kindFor(it), e, e.layer, isVector(e) || kindFor(it) === 'hidden');
    keepIds.push(e.id);
  }
  function extraBeforeFor(child: CadEntity) {
    if (extraBefore.length >= MAX_DRAWN) return;
    const d = leftOutPreviewD(child, doc, frame.map);
    if (d) extraBefore.push({ d, role: 'ignore' });
  }

  if (extraBefore.length) res.preview.before = [...res.preview.before, ...extraBefore];
  const leftOut = AI_LASER_LEFT_OUT_KINDS.flatMap((k) => (groups.has(k) ? [groups.get(k)!] : []));
  res.text = {
    engravedTexts,
    engravedStrokes: strokes.length,
    leftOut,
    leftOutCount: leftOut.reduce((n, g) => n + g.count, 0),
    keepIds,
    keepLoose,
  };
  if (engravedTexts > 0) {
    res.notes.push(
      engravedTexts === 1
        ? trFmt('Engraved 1 text as single-line strokes on ENGRAVE (as ENGRAVETEXT does).', {}, lang)
        : trFmt('Engraved {count} texts as single-line strokes on ENGRAVE (as ENGRAVETEXT does).', { count: engravedTexts }, lang),
    );
    res.noteLinks.push(null);
  }
  return res;
}

/**
 * Maps drawing coordinates to the preview's mm frame: units to mm, then the target-width scale about the same origin
 * the pipeline uses (the lower left corner of the CUT geometry, or of everything used when there is no CUT).
 */
function previewFrame(
  doc: CadDocument,
  view: ReturnType<typeof flatten>,
  textRole: (name: string) => AiLaserRole,
  strokes: readonly CadEntity[],
  res: AiLaserResult,
): { map: (p: Point2D) => Point2D } {
  const toMm = mmPerUnit(doc.settings.units);
  const s = res.stats.scaleApplied;
  if (!(Math.abs(s - 1) > 1e-9)) return { map: (p) => ({ x: p.x * toMm, y: p.y * toMm }) };
  let cut: BBox | null = null;
  let active: BBox | null = null;
  const grow = (a: BBox | null, b: BBox): BBox =>
    a ? { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) } : b;
  const consider = (e: CadEntity, r: AiLaserRole) => {
    if (r === 'ignore') return;
    let bb: BBox;
    try {
      bb = entityBBox(e, doc);
    } catch {
      return;
    }
    if (!Number.isFinite(bb.minX)) return;
    active = grow(active, bb);
    if (r === 'cut') cut = grow(cut, bb);
  };
  for (const it of view.items) if (isVector(it.entity)) consider(it.entity, view.resolve(it, textRole));
  for (const e of strokes) consider(e, 'engrave');
  const ref: BBox | null = cut ?? active;
  const ox = ref ? (ref as BBox).minX * toMm : 0;
  const oy = ref ? (ref as BBox).minY * toMm : 0;
  return { map: (p) => ({ x: ox + (p.x * toMm - ox) * s, y: oy + (p.y * toMm - oy) * s }) };
}

/** A left-out object as drawn in Before: text as its strokes, others by their curves or their outline box. */
function leftOutPreviewD(e: CadEntity, doc: CadDocument, map: (p: Point2D) => Point2D): string {
  const polys: Point2D[][] = [];
  if (TEXT_TYPES.has(e.type)) {
    const lines = shownLines(e, doc).map((l) => l.replace(/[^\s]/g, (ch) => (missingStrokeFontGlyphs(ch, strokeFontOf(e, doc)).length ? ' ' : ch)));
    const known = { ...e, text: lines.join('\n') } as CadEntity;
    if (known.type === 'text' || known.type === 'arctext') (known as { fieldExpr?: string }).fieldExpr = undefined;
    if (known.type === 'mtext') (known as { fieldExpr?: string }).fieldExpr = undefined;
    polys.push(...engraveTextStrokes(known, doc).strokes);
  } else if (e.type !== 'image' && e.type !== 'pdfunderlay' && e.type !== 'wipeout') {
    let prims: ReturnType<typeof entityToPrimitives> = [];
    try {
      prims = entityToPrimitives(e, doc);
    } catch {
      prims = [];
    }
    for (const p of prims.slice(0, 400)) {
      if (p.kind === 'segment') polys.push([p.p1, p.p2]);
      else if (p.kind === 'circle' || p.kind === 'arc') {
        const a0 = p.kind === 'arc' ? p.startAngle : 0;
        let sweep = p.kind === 'arc' ? p.endAngle - p.startAngle : Math.PI * 2;
        if (p.kind === 'arc' && p.clockwise) sweep = -((Math.PI * 2 - sweep) % (Math.PI * 2));
        else if (sweep <= 0) sweep += Math.PI * 2;
        const n = 24;
        polys.push(Array.from({ length: n + 1 }, (_, i) => ({ x: p.center.x + p.radius * Math.cos(a0 + (sweep * i) / n), y: p.center.y + p.radius * Math.sin(a0 + (sweep * i) / n) })));
      }
    }
  }
  if (polys.length === 0) {
    let bb: BBox;
    try {
      bb = entityBBox(e, doc);
    } catch {
      return '';
    }
    if (!Number.isFinite(bb.minX)) return '';
    polys.push([{ x: bb.minX, y: bb.minY }, { x: bb.maxX, y: bb.minY }, { x: bb.maxX, y: bb.maxY }, { x: bb.minX, y: bb.maxY }, { x: bb.minX, y: bb.minY }]);
  }
  const f = (n: number) => String(Math.round(n * 1000) / 1000);
  return polys
    .map((pts) => pts.map((p, i) => {
      const q = map(p);
      return `${i === 0 ? 'M' : 'L'}${f(q.x)} ${f(q.y)}`;
    }).join(''))
    .join('');
}

// ---------------------------------------------------------------------------------------------
// Result helpers
// ---------------------------------------------------------------------------------------------

/** Number of objects that are not in the laser file (0 when the result has no text information). */
export function aiLaserLeftOutCount(result: AiLaserResult): number {
  return (result as AiLaserTextResult).text?.leftOutCount ?? 0;
}

/**
 * Apply to the drawing, keeping everything that is not in the laser file: Apply removes only what went into it.
 * With nothing left out the result is the same as `applyAiLaserToDocument`.
 */
export function applyAiLaserKeepingLeftOut(
  doc: CadDocument,
  result: AiLaserResult,
  opts: { scopeIds?: ReadonlySet<string> | null; append?: boolean; placeBeside?: boolean } = {},
): CadDocument {
  const info = (result as AiLaserTextResult).text;
  if (opts.append || !info || (info.keepIds.length === 0 && info.keepLoose.length === 0)) return applyAiLaserToDocument(doc, result, opts);
  const keep = new Set(info.keepIds);
  const scope = opts.scopeIds && opts.scopeIds.size > 0 ? opts.scopeIds : null;
  const kept = doc.entities.filter((e) => e.isoLinkId || (scope && !scope.has(e.id)) || keep.has(e.id));
  // Added to what stays, so the drawing keeps its units and the laser output is scaled into them.
  return applyAiLaserToDocument({ ...doc, entities: [...kept, ...info.keepLoose.map((e) => ({ ...e, id: createId() }))] }, result, { append: true });
}
