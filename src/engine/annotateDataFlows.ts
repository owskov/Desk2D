/**
 * Annotation data flows for TCOUNT, STROKEFONT, WORKSHEET and DIMAUTOSPACE (preview group
 * `advanced_annotate_gdt`). Each flow starts verb-first (asks for objects when nothing is selected),
 * explains its choices in plain words and shows a ghost where something is placed.
 */
import { Point2D } from '@geom/index';
import {
  CadDocument,
  CadEntity,
  createId,
  createLiveWorksheet,
  entityBBox,
  EntityType,
  explodeStrokeTextToPolylines,
  firstVisibleBlockAttribute,
  isEntityLocked,
  missingStrokeFontGlyphs,
  Layer,
  parseNumberExpr,
  resolveDimensionCollisions,
  StrokeFontFamily,
  tcountDefaultMode,
  tcountTargetDisplayText,
  type TcountPlacementMode,
} from '@core/index';
import { historyLine, historyLineCount } from '@core/historyMessage';
import { evaluateFieldText } from '@scripting/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';
import { annotationLayerFor, createVerbFirstPickState, tableLayerFor, unusableLayerMessage } from './annotatePlacement';

// ---------------------------------------------------------------------------------------------
// TCOUNT
// ---------------------------------------------------------------------------------------------

const TCOUNT_TYPES = new Set(['text', 'mtext', 'leader', 'insert']);
const TCOUNT_MODE_WORD: Record<TcountPlacementMode, string> = {
  prefix: 'Before',
  suffix: 'After',
  overwrite: 'Replace',
};

function resolveTcountField(expr: string, doc: CadDocument, entity: CadEntity): string {
  return evaluateFieldText(expr, doc, entity, { space: 'model' });
}

function tcountSamplePreview(firstText: string, mode: TcountPlacementMode): string {
  const flat = firstText.replace(/\s+/g, ' ').trim();
  const short = flat.length > 18 ? `${flat.slice(0, 17).trimEnd()}…` : flat;
  if (!short) return '"" → "1"';
  if (mode === 'prefix') return `"${short}" → "1 ${short}"`;
  if (mode === 'suffix') return `"${short}" → "${short} 1"`;
  return `"${short}" → "1"`;
}

export function buildTcountOptionsState(
  doc: CadDocument,
  entityIds: readonly string[],
  mode: TcountPlacementMode,
): ActiveCommandState {
  const idSet = new Set(entityIds);
  const eligible = doc.entities.filter(
    (e) => idSet.has(e.id) && tcountTargetDisplayText(e, doc, resolveTcountField) !== null,
  );
  const sorted = [...eligible].sort((a, b) => {
    const ba = entityBBox(a, doc);
    const bb = entityBBox(b, doc);
    return ba.minX - bb.minX || bb.maxY - ba.maxY;
  });
  const firstText = sorted[0] ? (tcountTargetDisplayText(sorted[0], doc, resolveTcountField) ?? '') : '';
  const example = tcountSamplePreview(firstText, mode);
  const count = eligible.length;
  const countLabel = count === 1 ? '1 object' : `${count} objects`;
  return {
    name: 'TCOUNT',
    step: 0,
    mode,
    prompt: `TCOUNT (${countLabel}) · ${TCOUNT_MODE_WORD[mode]} (${example}): Pick a numbering below, or type prefix,start,step (optional: digits,suffix,x|y):`,
    options: [
      { label: 'Before', keyword: 'BEFORE', pressed: mode === 'prefix' },
      { label: 'After', keyword: 'AFTER', pressed: mode === 'suffix' },
      { label: 'Replace', keyword: 'REPLACE', pressed: mode === 'overwrite' },
      { label: '1, 2, 3 … left → right', keyword: ',1,1' },
      { label: 'D-01, D-02 … left → right', keyword: 'D-,1,1,2' },
      { label: 'P-1, P-2 … top → bottom', keyword: 'P-,1,1,0,,y' },
      { label: '1, 2, 3 … in pick order', keyword: ',1,1,0,,select' },
    ],
    points: [],
    entityIds: [...entityIds],
  };
}

export function startTcount(doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult {
  const targets = [...selectedIds].filter((id) => {
    const e = doc.entities.find((x) => x.id === id);
    return Boolean(e && TCOUNT_TYPES.has(e.type));
  });
  if (targets.length === 0) {
    return createVerbFirstPickState(
      'TCOUNT',
      'the texts, leaders or blocks to number',
      selectedIds.size > 0 ? 'TCOUNT: The selection has no text, leader or block — pick the ones to number.' : undefined,
    );
  }
  let eligibleCount = 0;
  let lockedCount = 0;
  let noAttrCount = 0;
  for (const id of targets) {
    const e = doc.entities.find((x) => x.id === id);
    if (!e) continue;
    if (isEntityLocked(e, doc)) {
      lockedCount++;
      continue;
    }
    if (e.type === 'insert' && !firstVisibleBlockAttribute(e, doc)) {
      noAttrCount++;
      continue;
    }
    eligibleCount++;
  }
  if (eligibleCount === 0) {
    if (lockedCount > 0 && noAttrCount === 0) {
      return {
        nextState: null,
        logs: [historyLineCount(
          lockedCount,
          'TCOUNT: Skipped 1 object on a locked layer — nothing numbered.',
          'TCOUNT: Skipped {count} objects on locked layers — nothing numbered.',
        )],
      };
    }
    if (noAttrCount > 0 && lockedCount === 0) {
      return {
        nextState: null,
        logs: [historyLineCount(
          noAttrCount,
          'TCOUNT: The selected block has no visible attribute to number — nothing changed.',
          'TCOUNT: None of the {count} selected blocks have a visible attribute to number — nothing changed.',
        )],
      };
    }
    return {
      nextState: null,
      logs: [historyLine(
        'TCOUNT: Nothing to number ({locked} on locked layers, {noAttr} without a visible attribute).',
        { locked: lockedCount, noAttr: noAttrCount },
      )],
    };
  }
  const defaultMode = tcountDefaultMode(doc, targets, resolveTcountField);
  return {
    nextState: buildTcountOptionsState(doc, targets, defaultMode),
    expectText: true,
  };
}

// ---------------------------------------------------------------------------------------------
// STROKEFONT: ask for the font and keep an editable copy of the source text (RAPPORT §4)
// ---------------------------------------------------------------------------------------------

export const STROKEFONT_SOURCE_LAYER = 'STROKEFONT-SOURCE';
const STROKE_FAMILIES: readonly StrokeFontFamily[] = ['simplex', 'romans', 'iso', 'gothic'];
const FAMILY_LABEL: Record<StrokeFontFamily, string> = { simplex: 'Simplex', romans: 'RomanS', iso: 'ISO', gothic: 'Gothic' };

function defaultFamily(doc: CadDocument, textIds: readonly string[]): StrokeFontFamily {
  const first = doc.entities.find((e) => e.id === textIds[0]);
  if (first?.type === 'text' && first.styleName) {
    const style = doc.textStyles?.find((s) => s.name.toLowerCase() === first.styleName!.toLowerCase());
    if (style?.strokeFont && style.strokeFont !== 'none') return style.strokeFont as StrokeFontFamily;
  }
  return 'simplex';
}

function strokeFontState(textIds: readonly string[], family: StrokeFontFamily, keepCopy: boolean): ActiveCommandState {
  return {
    name: 'STROKEFONT',
    step: 1,
    mode: `${family}|${keepCopy ? 'keep' : 'drop'}`,
    entityIds: [...textIds],
    points: [],
    prompt: `STROKEFONT (${textIds.length} text${textIds.length === 1 ? '' : 's'}): font ${FAMILY_LABEL[family]} · ${
      keepCopy ? `editable copy kept on hidden layer "${STROKEFONT_SOURCE_LAYER}"` : 'no editable copy'
    } — press Enter to convert:`,
    options: [
      { label: 'Convert', keyword: 'CONVERT' },
      ...STROKE_FAMILIES.map((f) => ({ label: FAMILY_LABEL[f], keyword: f.toUpperCase() })),
      { label: keepCopy ? 'Do not keep a copy' : 'Keep editable copy', keyword: 'COPY' },
    ],
  };
}

export function startStrokeFont(doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult {
  const textIds = [...selectedIds].filter((id) => doc.entities.find((e) => e.id === id)?.type === 'text');
  if (textIds.length === 0) {
    return createVerbFirstPickState(
      'STROKEFONT',
      'the single-line TEXT objects to turn into engraving strokes',
      selectedIds.size > 0 ? 'STROKEFONT: The selection has no single-line TEXT (MText is not supported).' : undefined,
    );
  }
  return { nextState: strokeFontState(textIds, defaultFamily(doc, textIds), true) };
}

export function convertTextsToStrokes(
  d: CadDocument,
  textIds: readonly string[],
  family: StrokeFontFamily,
  keepCopy: boolean,
): { doc: CadDocument; createdIds: string[]; convertedCount: number; skippedCount: number; missingChars: string[] } {
  const idSet = new Set(textIds);
  const created: CadEntity[] = [];
  const kept: CadEntity[] = [];
  let skippedCount = 0;
  let convertedCount = 0;
  const missingChars = new Set<string>();
  for (const e of d.entities) {
    if (!idSet.has(e.id) || e.type !== 'text') continue;
    const resolved = evaluateFieldText(e.fieldExpr || e.text, d, e, { space: 'model' });
    const groupId = createId('stroke');
    const missing = missingStrokeFontGlyphs(resolved, family);
    const strokes = missing.length > 0 ? [] : explodeStrokeTextToPolylines(e, family, resolved);
    if (strokes.length === 0) {
      // A character the font cannot draw (e.g. "©" in "PUMP ©") would silently vanish: leave the text as it is.
      missing.forEach((c) => missingChars.add(c));
      idSet.delete(e.id);
      skippedCount += 1;
      continue;
    }
    convertedCount += 1;
    created.push(...strokes.map((p) => ({ ...p, groupId })));
    if (keepCopy) kept.push({ ...e, layer: STROKEFONT_SOURCE_LAYER });
  }
  let layers = d.layers;
  if (keepCopy && kept.length > 0 && !layers.some((l) => l.name === STROKEFONT_SOURCE_LAYER)) {
    const src: Layer = {
      name: STROKEFONT_SOURCE_LAYER,
      color: '#9ca3af',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: false,
      frozen: false,
      locked: false,
      printable: false,
      description: 'Editable source text kept by STROKEFONT (turn on to edit and convert again).',
    };
    layers = [...layers, src];
  }
  const entities = d.entities.flatMap((e) => {
    if (!idSet.has(e.id) || e.type !== 'text') return [e];
    return keepCopy ? [kept.find((k) => k.id === e.id)!] : [];
  });
  return {
    doc: { ...d, layers, entities: [...entities, ...created] },
    createdIds: created.map((c) => c.id),
    convertedCount,
    skippedCount,
    missingChars: [...missingChars],
  };
}

export function handleStrokeFontInput(state: ActiveCommandState, rawInput: string, doc: CadDocument): CommandActionResult {
  const ids = state.entityIds ?? [];
  const [fam0, keep0] = (state.mode ?? 'simplex|keep').split('|');
  let family = (STROKE_FAMILIES.includes(fam0 as StrokeFontFamily) ? fam0 : 'simplex') as StrokeFontFamily;
  let keep = keep0 !== 'drop';
  const up = rawInput.trim().toUpperCase();
  if (!up || up === 'CONVERT') {
    const preview = convertTextsToStrokes(doc, ids, family, keep);
    const chars = preview.missingChars.length ? ` (${preview.missingChars.map((c) => `"${c}"`).join(' ')})` : '';
    const skipNote =
      preview.skippedCount > 0
        ? ` ${preview.skippedCount} text(s) left unchanged — the ${FAMILY_LABEL[family]} font cannot draw some of their characters${chars}.`
        : '';
    if (preview.convertedCount === 0) {
      return {
        nextState: state,
        logs: [`STROKEFONT: Nothing converted — the ${FAMILY_LABEL[family]} font cannot draw some characters${chars}. Pick another font, edit the text, or Esc.`],
      };
    }
    return {
      nextState: null,
      // Reuse the converted strokes so the selection matches the saved ids.
      docPatch: (d) => (d === doc ? preview.doc : convertTextsToStrokes(d, ids, family, keep).doc),
      pushUndo: true,
      selection: new Set(preview.createdIds),
      logs: [
        `STROKEFONT: Converted ${preview.convertedCount} text object(s) into ${preview.createdIds.length} single-line stroke(s) (${FAMILY_LABEL[family]}).` +
          (keep ? ` The editable text is kept on hidden layer "${STROKEFONT_SOURCE_LAYER}".` : '') +
          skipNote,
      ],
    };
  }
  if (up === 'COPY') keep = !keep;
  else if (STROKE_FAMILIES.includes(up.toLowerCase() as StrokeFontFamily)) family = up.toLowerCase() as StrokeFontFamily;
  else return { nextState: state, logs: ['STROKEFONT: Choose a font, toggle the copy, or press Enter to convert.'] };
  return { nextState: strokeFontState(ids, family, keep) };
}

export function computeStrokeFontPreview(state: ActiveCommandState, doc: CadDocument): CommandPreview {
  const [fam] = (state.mode ?? 'simplex').split('|');
  const family = (STROKE_FAMILIES.includes(fam as StrokeFontFamily) ? fam : 'simplex') as StrokeFontFamily;
  const ids = new Set(state.entityIds ?? []);
  const entities: CadEntity[] = [];
  for (const e of doc.entities) {
    if (!ids.has(e.id) || e.type !== 'text') continue;
    const resolved = evaluateFieldText(e.fieldExpr || e.text, doc, e, { space: 'model' });
    // Same rule as Convert: a text the font cannot fully draw stays text, so it gets no ghost.
    if (missingStrokeFontGlyphs(resolved, family).length > 0) continue;
    entities.push(...explodeStrokeTextToPolylines(e, family, resolved));
  }
  return { entities, rubberBands: [] };
}

// ---------------------------------------------------------------------------------------------
// WORKSHEET: filter what is listed and place it with a ghost (RAPPORT §4: 34 rows incl. dims & IDs)
// ---------------------------------------------------------------------------------------------

export const WORKSHEET_COLUMNS = ['Type', 'Layer', 'Label', 'Length', 'Area'];
const GEOMETRY_TYPES: EntityType[] = ['line', 'polyline', 'circle', 'arc', 'ellipse', 'spline', 'insert', 'region', 'donut', 'mline', 'hatch'];

type WorksheetFilter = 'geometry' | 'all' | 'layer';

function worksheetTextHeight(state: ActiveCommandState, doc: CadDocument): number {
  const n = state.numbers?.[0];
  return n !== undefined && Number.isFinite(n) && n > 0 ? n : (doc.settings.textHeight || 10);
}

function worksheetOptions(state: ActiveCommandState, doc: CadDocument) {
  const filter = (state.mode as WorksheetFilter) || 'geometry';
  const textHeight = worksheetTextHeight(state, doc);
  const columns = { columns: WORKSHEET_COLUMNS, omitEmptyLabel: true, textHeight };
  if (filter === 'all') return { ...columns, title: 'LIVE WORKSHEET' };
  if (filter === 'layer') return { ...columns, title: `LIVE WORKSHEET — ${doc.currentLayer}`, filterLayer: doc.currentLayer };
  return { ...columns, title: 'LIVE WORKSHEET — GEOMETRY', filterTypes: GEOMETRY_TYPES };
}

export function buildWorksheetAt(state: ActiveCommandState, doc: CadDocument, at: Point2D) {
  const tbl = createLiveWorksheet(doc, at, worksheetOptions(state, doc));
  return { ...tbl, layer: tableLayerFor(doc) };
}

function worksheetPrompt(filter: WorksheetFilter, rows: number, hasSel: boolean): string {
  const what = filter === 'all' ? 'all objects' : filter === 'layer' ? 'objects on the current layer' : 'geometry only (no dimensions or text)';
  return `WORKSHEET: ${rows} row(s) — ${what}. Click where the table goes${hasSel ? ', or choose [Refresh/Edit]' : ''}:`;
}

export function startWorksheet(doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult {
  const selWs = [...selectedIds].find((id) => {
    const e = doc.entities.find((x) => x.id === id);
    return e?.type === 'table' && Boolean(e.worksheetBinding);
  });
  const initH = doc.settings.textHeight || 10;
  const base: ActiveCommandState = {
    name: 'WORKSHEET',
    step: 0,
    mode: 'geometry',
    prompt: '',
    options: worksheetChips('geometry', Boolean(selWs)),
    points: [],
    numbers: [initH],
    entityIds: selWs ? [selWs] : undefined,
  };
  const rows = buildWorksheetAt(base, doc, { x: 0, y: 0 }).rows - 1;
  return { nextState: { ...base, prompt: worksheetPrompt('geometry', rows, Boolean(selWs)) } };
}

function worksheetChips(filter: WorksheetFilter, hasSel: boolean) {
  return [
    { label: `${filter === 'geometry' ? '● ' : ''}Geometry only`, keyword: 'GEOMETRY' },
    { label: `${filter === 'all' ? '● ' : ''}All objects`, keyword: 'ALLOBJECTS' },
    { label: `${filter === 'layer' ? '● ' : ''}Current layer`, keyword: 'LAYERONLY' },
    { label: 'Text Height', keyword: 'HEIGHT' },
    { label: 'Refresh all worksheets', keyword: 'REFRESH' },
    ...(hasSel ? [{ label: 'Edit cell (row,col,value)', keyword: 'EDIT' }] : []),
  ];
}

/** Filter and text-height input for WORKSHEET; returns null for other input (handled by the existing v4 handler). */
export function handleWorksheetFilterInput(state: ActiveCommandState, rawInput: string, doc: CadDocument): CommandActionResult | null {
  if (state.name !== 'WORKSHEET') return null;
  if (state.step === 1) {
    const trimmed = rawInput.trim();
    const curH = worksheetTextHeight(state, doc);
    const hasSel = Boolean(state.entityIds?.[0]);
    const filter = (state.mode as WorksheetFilter) || 'geometry';
    if (!trimmed) {
      const next: ActiveCommandState = { ...state, step: 0, options: worksheetChips(filter, hasSel) };
      const rows = buildWorksheetAt(next, doc, { x: 0, y: 0 }).rows - 1;
      return { nextState: { ...next, prompt: worksheetPrompt(filter, rows, hasSel) } };
    }
    const parsed = parseNumberExpr(trimmed);
    if (parsed === null || !Number.isFinite(parsed) || parsed <= 0) {
      return { nextState: state, logs: ['WORKSHEET: Text height must be greater than 0.'] };
    }
    const nextH = Math.max(0.001, parsed);
    const next: ActiveCommandState = { ...state, step: 0, numbers: [nextH], options: worksheetChips(filter, hasSel) };
    const rows = buildWorksheetAt(next, doc, { x: 0, y: 0 }).rows - 1;
    return { nextState: { ...next, prompt: worksheetPrompt(filter, rows, hasSel) } };
  }
  if (state.step !== 0 || (state.mode && !['geometry', 'all', 'layer'].includes(state.mode))) return null;
  const up = rawInput.trim().toUpperCase();
  if (up === 'HEIGHT' || up === 'H') {
    const curH = Number(worksheetTextHeight(state, doc).toFixed(4));
    return {
      nextState: {
        ...state,
        step: 1,
        options: [],
        prompt: `WORKSHEET: Specify text height <${curH}>:`,
      },
    };
  }
  const map: Record<string, WorksheetFilter> = { GEOMETRY: 'geometry', ALLOBJECTS: 'all', LAYERONLY: 'layer' };
  const filter = map[up];
  if (!filter) return null;
  const hasSel = Boolean(state.entityIds?.[0]);
  const next = { ...state, mode: filter, options: worksheetChips(filter, hasSel) };
  const rows = buildWorksheetAt(next, doc, { x: 0, y: 0 }).rows - 1;
  return { nextState: { ...next, prompt: worksheetPrompt(filter, rows, hasSel) } };
}

export function handleWorksheetPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument): CommandActionResult {
  if (state.step !== 0 || state.mode === 'EDIT_CELL') return { nextState: state };
  const tbl = buildWorksheetAt(state, doc, worldPt);
  const blocked = unusableLayerMessage(doc, [tbl.layer], 'WORKSHEET');
  if (blocked) return { nextState: state, logs: [blocked] };
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: [...d.entities, tbl] }),
    pushUndo: true,
    selection: new Set([tbl.id]),
    logs: [`WORKSHEET: Inserted a Live Worksheet with ${tbl.rows - 1} row(s). Run WORKSHEET › Refresh after changing the drawing.`],
  };
}

export function computeWorksheetPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview | null {
  if (state.name !== 'WORKSHEET' || state.step !== 0 || state.mode === 'EDIT_CELL') return null;
  return { entities: [buildWorksheetAt(state, doc, cursor)], rubberBands: [] };
}

// ---------------------------------------------------------------------------------------------
// DIMAUTOSPACE: report exactly what moved and select it
// ---------------------------------------------------------------------------------------------

/** Dimensions DIMAUTOSPACE may move: on a visible, unlocked, unfrozen layer and (if given) in the picked set. */
function autoSpaceMovable(doc: CadDocument, onlyIds?: ReadonlySet<string>) {
  return (d: { id: string; layer: string }) => {
    if (onlyIds && !onlyIds.has(d.id)) return false;
    const l = doc.layers.find((x) => x.name === d.layer);
    return !l || (l.visible !== false && !l.frozen && !l.locked);
  };
}

/**
 * Noun-first: space out the selected dimensions. Nothing selected: show what would move (ghost) and ask
 * before changing the whole drawing — [Move all N] / [Pick dimensions] / [Cancel].
 */
export function startDimAutoSpace(doc: CadDocument, selectedIds: ReadonlySet<string> = new Set()): CommandActionResult {
  const picked = new Set([...selectedIds].filter((id) => doc.entities.some((e) => e.id === id && e.type === 'dimension')));
  if (picked.size > 0) {
    const movable = autoSpaceMovable(doc);
    if (![...picked].some((id) => movable(doc.entities.find((e) => e.id === id)!))) {
      return { nextState: null, logs: [`DIMAUTOSPACE: The ${picked.size} selected dimension(s) are on locked, hidden or frozen layers — unlock, show or thaw that layer in the Layers panel to move them.`] };
    }
    return applyDimAutoSpace(doc, picked);
  }
  const note = selectedIds.size > 0 ? ['DIMAUTOSPACE: The selection has no dimensions — showing the whole drawing instead.'] : [];
  const preview = resolveDimensionCollisions(doc, undefined, autoSpaceMovable(doc));
  if (preview.adjustedCount === 0) {
    const res = applyDimAutoSpace(doc, undefined);
    return { ...res, logs: [...note, ...(res.logs ?? [])] };
  }
  // The ghost is computed once here, not on every mouse move (AGENTS.md §2.3).
  const ghost = preview.doc.entities.filter((e, i) => e.type === 'dimension' && e !== doc.entities[i]);
  return {
    ...(note.length ? { logs: note } : {}),
    nextState: {
      pendingEntities: ghost,
      name: 'DIMAUTOSPACE',
      step: 0,
      prompt: `DIMAUTOSPACE: ${preview.adjustedCount} dimension(s) need spacing or have crossing extension lines (ghost shows the result: shorter inside, longer outside). Move them all outward, or pick which ones:`,
      options: [
        { label: `Move all ${preview.adjustedCount}`, keyword: 'ALL' },
        { label: 'Pick dimensions', keyword: 'PICK' },
        { label: 'Cancel', keyword: 'CANCEL' },
      ],
      points: [],
      entityIds: [],
    },
  };
}

export function handleDimAutoSpaceInput(state: ActiveCommandState, rawInput: string, doc: CadDocument): CommandActionResult {
  const up = rawInput.trim().toUpperCase();
  if (up === 'CANCEL') return { nextState: null, logs: ['DIMAUTOSPACE: Cancelled — nothing moved.'] };
  if (up === 'PICK') return createVerbFirstPickState('DIMAUTOSPACE', 'the dimensions to space out');
  if (up === 'ALL') return applyDimAutoSpace(doc, undefined);
  // No default: an empty Enter / Space must not change the whole drawing.
  return { nextState: state, logs: ['DIMAUTOSPACE: Click "Move all", "Pick dimensions" or "Cancel" (nothing moved yet).'] };
}

export function computeDimAutoSpacePreview(state: ActiveCommandState): CommandPreview {
  return { entities: state.pendingEntities ?? [], rubberBands: [] };
}

function applyDimAutoSpace(doc: CadDocument, onlyIds: ReadonlySet<string> | undefined): CommandActionResult {
  const res = resolveDimensionCollisions(doc, undefined, autoSpaceMovable(doc, onlyIds));
  const movedIds = res.doc.entities
    .filter((e, i) => e.type === 'dimension' && e !== doc.entities[i])
    .map((e) => e.id);
  if (res.adjustedCount === 0) {
    return {
      nextState: null,
      executed: true,
      logs: [
        res.unresolvedCount > 0
          ? `DIMAUTOSPACE: ${res.unresolvedCount} dimension(s) still have crowded text or crossing lines — select both dimensions, or adjust with grips and use Dim Break > Automatic.`
          : onlyIds
            ? `DIMAUTOSPACE: None of the ${onlyIds.size} selected dimension(s) have overlapping labels or crossing extension lines.`
            : 'DIMAUTOSPACE: No overlapping dimension labels or crossing extension lines found.',
      ],
    };
  }
  return {
    nextState: null,
    executed: true,
    docPatch: (d) => resolveDimensionCollisions(d, undefined, autoSpaceMovable(d, onlyIds)).doc,
    pushUndo: true,
    selection: new Set(movedIds),
    logs: [
      `DIMAUTOSPACE: Moved ${res.adjustedCount} dimension(s) outward, shorter inside and longer outside (now selected; Ctrl+Z undoes)${
        res.unresolvedCount > 0 ? `; ${res.unresolvedCount} still crowded or crossing — select both dimensions or use Dim Break > Automatic` : ''
      }.`,
    ],
  };
}
