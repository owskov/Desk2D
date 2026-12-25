import { autoDimensionDocument, type AutoDimensionResult } from '../libs/core/partDimensions';
import { annotationLayerFor, dimLayerOutcome } from '@core/annotationLayer';
import type { PartStrategy } from '../libs/core/partLayout';
import { entityBBox, resolveDimStyle, type CadDocument } from '@core/index';
import { bboxUnion, isBBoxValid } from '@geom/index';
import { createVerbFirstPickState } from './annotatePlacement';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

// Include the outline even if some dimensions were already present. Fitting the
// entire drawing here would shrink a selected part amongst unrelated objects.
function fitPart(plan: AutoDimensionResult, preview: boolean): CommandActionResult['zoomAction'] {
  let box = plan.fitBounds ?? plan.partBounds;
  if (!box) return;
  const first = plan.doc.entities.length - plan.added - (plan.centerLinesAdded ?? 0);
  let tinyText = false;
  for (let i = first; i < plan.doc.entities.length; i++) {
    const e = plan.doc.entities[i];
    if (e.type === 'dimension') {
      const style = resolveDimStyle(e, plan.doc);
      if (style.textHeight * style.scale * plan.doc.camera.zoom < 9) tinyText = true;
    }
    const b = entityBBox(e, plan.doc);
    if (isBBoxValid(b)) box = bboxUnion(box, b);
  }
  // The prompt floats over the top of the canvas. At laptop widths the command
  // options can wrap and reduce its height after the first zoom has run.
  const height = box.maxY - box.minY;
  // The partial-selection warning can push the input onto another row.
  const bottomPadding = plan.partialSelection ? 0.16 : 0.11;
  return { window: [{ x: box.minX, y: box.minY - (preview ? height * bottomPadding : 0) },
    { x: box.maxX, y: box.maxY + (preview ? height * 0.18 : 0) }], onlyIfClipped: !tinyText };
}

export function startSmartDimPick(ids: readonly string[] = [], note?: string): CommandActionResult {
  const pick = createVerbFirstPickState('SMARTDIM', 'one part including its holes', note, ids);
  if (pick.nextState) pick.nextState.prompt = note
    ? note + ' Choose Done after selecting.'
    : 'Click objects or draw a box around the outline and holes, then choose Done.';
  return pick;
}

function pickPart(ids: readonly string[] = [], note?: string): CommandActionResult {
  return startSmartDimPick(ids, note);
}

function counts(plan: AutoDimensionResult, separator: string) {
  const lines = plan.centerLinesAdded ?? 0;
  return `${plan.added} dimension${plan.added === 1 ? '' : 's'}${separator}${lines} centre line${lines === 1 ? '' : 's'}`;
}

// Only an unchanged set just applied in this editor may be laid out again.
// Entity edits and file imports create a new array, invalidating ownership.
// The weak key also permits Undo to restore the earlier partial state.
type PartialSet = {
  selection: ReadonlySet<string>;
  baseCount: number;
  holes: number;
  addedHoleCounts: ReadonlyMap<number,number>;
  bounds: NonNullable<AutoDimensionResult['partBounds']>;
  layers: CadDocument['layers'];
  blocks: CadDocument['blocks'];
};
const partialSets = new WeakMap<CadDocument['entities'],PartialSet>();

// A locked CENTER layer suppresses marks, not the holes being dimensioned.
function holeCount(plan: AutoDimensionResult) {
  return plan.holeGroups.reduce((total, group) => total + group.count, 0);
}

function editorPlan(doc: CadDocument, ids: ReadonlySet<string>, strategy: PartStrategy) {
  const options = {strategy,selection:ids.size ? ids : undefined,interactive:true};
  const previous = partialSets.get(doc.entities);
  if (previous && previous.layers === doc.layers && previous.blocks === doc.blocks &&
      (!ids.size || [...previous.selection].every(id=>ids.has(id)))) {
    const base = {...doc,entities:doc.entities.slice(0,previous.baseCount)};
    const next = autoDimensionDocument(base,options);
    const b = next.partBounds, old = previous.bounds;
    if (b && b.minX===old.minX && b.minY===old.minY && b.maxX===old.maxX && b.maxY===old.maxY &&
        holeCount(next) > previous.holes && next.added > 0 &&
        // A replacement must restore every count it removes. An existing
        // label for an unrelated diameter does not prevent expansion.
        [...previous.addedHoleCounts].every(([d,n])=>(next.addedHoleCounts?.get(d) ?? 0) >= n)) {
      return {plan: next, baseCount:previous.baseCount};
    }
  }
  return {plan:autoDimensionDocument(doc,options),baseCount:undefined};
}

export function startSmartDim(doc: CadDocument, ids: ReadonlySet<string>, strategy: PartStrategy = 'auto'): CommandActionResult {
  const selection = ids.size ? ids : undefined;
  const {plan,baseCount} = editorPlan(doc,ids,strategy);
  const count = plan.added + (plan.centerLinesAdded ?? 0);
  if (!count) {
    const message = plan.notes.join(' ');
    if (plan.canReselect) {
      return pickPart([...ids], message);
    }
    if (doc.activeSpace !== 'model') {
      return {
        nextState: null,
        logs: [`Smart Dimension: ${message}`],
        outcome: {
          cmd: 'SMARTDIM',
          summary: message,
          tone: 'info',
          zero: true,
          persistent: true,
          smartDimAction: 'switchToModel',
        },
      };
    }
    if (plan.skippedDuplicates > 0) {
      const tip = (plan.warnings.length ? ' Nothing added.' : '') +
        ' To change method, undo Smart Dimension first (Ctrl+Z if it was your last edit).';
      return {
        nextState: null,
        executed: true,
        logs: [`Smart Dimension: ${message}${tip}`],
        outcome: {
          cmd: 'SMARTDIM',
          summary: plan.warnings.length > 0 ? message : 'All dimensions for this part are already in place.',
          tone: 'info',
          scope: selection ? 'selection' : 'drawing',
          zero: true,
          persistent: true,
          smartDimAction: 'alreadyDimensioned',
        },
      };
    }
    const hasVisibleGeom = doc.entities.some((e) => e.visible !== false);
    return {
      nextState: null,
      logs: [`Smart Dimension: ${message}`],
      outcome: {
        cmd: 'SMARTDIM',
        summary: message,
        tone: 'info',
        scope: selection ? 'selection' : 'drawing',
        zero: true,
        persistent: true,
        ...(hasVisibleGeom ? { smartDimAction: 'pickPart' as const } : {}),
      },
    };
  }
  const ghost = plan.doc.entities.slice(-count);
  const scope = selection ? `${selection.size} selected` : 'all visible';
  return {
    logs: plan.warnings,
    zoomAction: fitPart(plan, true),
    nextState: {
      name: 'SMARTDIM', step: 0, mode: strategy, points: [], entityIds: [...ids], pendingEntities: ghost,
      previewDimStyles: {dimStyle: plan.doc.dimStyle, dimStyles: plan.doc.dimStyles},
      previewBaseCount: baseCount,
      prompt: (baseCount === undefined ? 'Preview' : 'Preview · Update partial dimensions') +
        ` · ${scope} · ${strategy === 'baseline' ? 'From datum' : strategy} · ${counts(plan, ' · ')}` +
        (plan.warnings.length > 1 ? ` · ${plan.warnings.length} warnings (see history)` : '') +
        (plan.warnings[0] ? ` · ${plan.warnings[0]}` : ''),
      options: [
        { label: 'Apply', keyword: 'APPLY' },
        { label: 'Pick part', keyword: 'PICK' },
        { label: 'Auto', keyword: 'AUTO', pressed: strategy === 'auto' },
        { label: 'From datum', keyword: 'BASELINE', pressed: strategy === 'baseline' },
        { label: 'Chain', keyword: 'CHAIN', pressed: strategy === 'chain' },
        { label: 'Cancel', keyword: 'CANCEL' },
      ],
    },
  };
}

export function smartDimInput(state: ActiveCommandState, input: string, doc: CadDocument): CommandActionResult {
  const keyword = input.trim().toUpperCase();
  const ids = new Set(state.entityIds);
  if (keyword === 'CANCEL') return { nextState: null, logs: ['Smart Dimension cancelled.'] };
  if (keyword === 'PICK') return pickPart(state.entityIds);
  if (keyword === 'BASELINE' || keyword === 'CHAIN' || keyword === 'AUTO') {
    return startSmartDim(doc, ids, keyword.toLowerCase() as PartStrategy);
  }
  if (keyword && keyword !== 'APPLY') return { nextState: state, logs: ['Choose Apply, Pick part, Auto, From datum (Baseline), Chain or Cancel.'] };
  const {plan:result,baseCount} = editorPlan(doc,ids,state.mode as PartStrategy);
  if (baseCount !== state.previewBaseCount) return startSmartDim(doc,ids,state.mode as PartStrategy);
  const count = result.added + (result.centerLinesAdded ?? 0);
  if (!count) {
    const message = result.notes.join(' ');
    return {
      nextState: null,
      ...(result.skippedDuplicates > 0 ? { executed: true } : {}),
      logs: result.notes,
      outcome: {
        cmd: 'SMARTDIM',
        summary: result.skippedDuplicates > 0 && result.warnings.length === 0
          ? 'All dimensions for this part are already in place.'
          : message,
        tone: 'info',
        scope: ids.size ? 'selection' : 'drawing',
        zero: true,
        persistent: true,
        smartDimAction: result.skippedDuplicates > 0 ? 'alreadyDimensioned' : 'pickPart',
      },
    };
  }
  if (result.partialSelection && result.partBounds && result.addedHoleCounts && ids.size) {
    partialSets.set(result.doc.entities,{
      selection:ids,baseCount:result.doc.entities.length-count,holes:holeCount(result),
      addedHoleCounts:result.addedHoleCounts,
      bounds:result.partBounds,layers:result.doc.layers,blocks:result.doc.blocks,
    });
  }
  return {
    nextState: null, executed: true, pushUndo: true, undoLabel: 'Smart Dimension', zoomAction: fitPart(result, false),
    selection: new Set(),
    docPatch: d => ({ ...d, entities: result.doc.entities, layers: result.doc.layers, dimStyle: result.doc.dimStyle,
      dimStyles: result.doc.dimStyles }),
    logs: [`Smart Dimension: ${counts(result, ', ')}. Check references and other features. Ctrl+Z undoes.`,
      ...result.notes.filter((n) => n.startsWith('SMARTDIM: Placed on layer') || n.startsWith('SMARTDIM: The layer')), ...result.warnings],
    // maal-paa-valgt-lag-01: dimensions off the current layer are shown above the command line with a one-click move.
    ...((o) => (o && result.added ? { outcome: o } : {}))(dimLayerOutcome(doc, 'SMARTDIM', annotationLayerFor(doc, 'dim'))),
  };
}
