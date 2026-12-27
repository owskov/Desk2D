import { autoDimensionDocument, type AutoDimensionResult } from '../libs/core/partDimensions';
import { annotationLayerFor, dimLayerOutcome } from '@core/annotationLayer';
import type { PartStrategy } from '../libs/core/partLayout';
import type { CadDocument } from '@core/index';
import { createVerbFirstPickState } from './annotatePlacement';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

export const SMARTDIM_PICK_PROMPT =
  'Select one part outline and its holes, then press Enter or choose Done to preview dimensions.';

export function startSmartDimPick(ids: readonly string[] = [], note?: string): CommandActionResult {
  const pick = createVerbFirstPickState('SMARTDIM', 'one part including its holes', note, ids);
  if (pick.nextState) {
    pick.nextState.prompt = note ? `${note} Choose Done after selecting.` : SMARTDIM_PICK_PROMPT;
  }
  return pick;
}

export const SMARTDIM_ONE_PART_PROMPT = 'Drag a box around one part and its holes. Choose Done to preview.';

function pickOnePart(ids: readonly string[] = [], note?: string): CommandActionResult {
  const pick = startSmartDimPick(ids, note);
  // Clear a multi-part preselection so a new window replaces it instead of adding to it.
  pick.selection = new Set(ids);
  if (pick.nextState) {
    if (!note) pick.nextState.prompt = SMARTDIM_ONE_PART_PROMPT;
    pick.nextState.options = pick.nextState.options.filter(option => option.keyword !== 'ALL');
  }
  return pick;
}

function counts(plan: AutoDimensionResult, separator: string) {
  const dims = `${plan.added} dimension${plan.added === 1 ? '' : 's'}`;
  const lines = plan.centerLinesAdded ?? 0;
  return lines > 0 ? `${dims}${separator}${lines} centre line${lines === 1 ? '' : 's'}` : dims;
}

// Only an unchanged set just applied in this editor may be laid out again.
// Entity edits and file imports create a new array, invalidating ownership.
// The weak key also permits Undo to restore the earlier partial state.
type PartialSet = {
  selection: ReadonlySet<string>;
  baseCount: number;
  holes: number;
  addedHoleCounts: ReadonlyMap<number, number>;
  bounds: NonNullable<AutoDimensionResult['partBounds']>;
  layers: CadDocument['layers'];
  blocks: CadDocument['blocks'];
};
const partialSets = new WeakMap<CadDocument['entities'], PartialSet>();

function holeCount(plan: AutoDimensionResult) {
  return plan.holeGroups.reduce((total, group) => total + group.count, 0);
}

function editorPlan(doc: CadDocument, ids: ReadonlySet<string>, strategy: PartStrategy) {
  // Interactive SMARTDIM follows the drawing's dimStyle/scale and does not add unwanted centerlines.
  const options = {
    strategy,
    selection: ids.size ? ids : undefined,
    interactive: true,
    centerMarks: false,
    symmetryAxes: false,
  };
  const previous = partialSets.get(doc.entities);
  if (
    previous &&
    previous.layers === doc.layers &&
    previous.blocks === doc.blocks &&
    (!ids.size || [...previous.selection].every((id) => ids.has(id)))
  ) {
    const base = { ...doc, entities: doc.entities.slice(0, previous.baseCount) };
    const next = autoDimensionDocument(base, options);
    const b = next.partBounds,
      old = previous.bounds;
    if (
      b &&
      b.minX === old.minX &&
      b.minY === old.minY &&
      b.maxX === old.maxX &&
      b.maxY === old.maxY &&
      holeCount(next) > previous.holes &&
      next.added > 0 &&
      // A replacement must restore every count it removes. An existing
      // label for an unrelated diameter does not prevent expansion.
      [...previous.addedHoleCounts].every(([d, n]) => (next.addedHoleCounts?.get(d) ?? 0) >= n)
    ) {
      return { plan: next, baseCount: previous.baseCount };
    }
  }
  return { plan: autoDimensionDocument(doc, options), baseCount: undefined };
}

export function startSmartDim(doc: CadDocument, ids: ReadonlySet<string>, strategy: PartStrategy = 'auto'): CommandActionResult {
  const selection = ids.size ? ids : undefined;
  const { plan, baseCount } = editorPlan(doc, ids, strategy);
  const count = plan.added + (plan.centerLinesAdded ?? 0);

  if (plan.multipleParts) {
    return pickOnePart([], selection ? 'Multiple parts selected. Selection cleared. Drag a box around one part and its holes.' : undefined);
  }

  // Without a selection, never warn about holes or multiple/open contours before the user picks a part.
  if (!selection && doc.activeSpace === 'model' && (plan.canReselect || (count > 0 && plan.ambiguousWholeDrawing))) {
    return startSmartDimPick([]);
  }

  if (!count) {
    const message = plan.notes.join(' ');
    if (plan.canReselect) {
      const keep = plan.noMeasurableSelection ? [] : [...ids];
      if (selection && editorPlan(doc, new Set(), 'auto').plan.multipleParts) return pickOnePart(keep, message);
      return startSmartDimPick(keep, message);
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
      const tip =
        (plan.warnings.length ? ' Nothing added.' : '') +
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
    nextState: {
      name: 'SMARTDIM',
      step: 0,
      mode: strategy,
      points: [],
      entityIds: [...ids],
      pendingEntities: ghost,
      previewDimStyles: { dimStyle: plan.doc.dimStyle, dimStyles: plan.doc.dimStyles },
      previewBaseCount: baseCount,
      prompt:
        (baseCount === undefined ? 'Preview' : 'Preview · Update partial dimensions') +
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
  if (keyword === 'PICK') {
    if (ids.size) {
      const { plan } = editorPlan(doc, new Set(), 'auto');
      if (plan.multipleParts) return pickOnePart();
    }
    return startSmartDimPick(state.entityIds);
  }
  if (keyword === 'BASELINE' || keyword === 'CHAIN' || keyword === 'AUTO') {
    return startSmartDim(doc, ids, keyword.toLowerCase() as PartStrategy);
  }
  if (keyword && keyword !== 'APPLY') return { nextState: state, logs: ['Choose Apply, Pick part, Auto, From datum (Baseline), Chain or Cancel.'] };
  const { plan: result, baseCount } = editorPlan(doc, ids, state.mode as PartStrategy);
  if (baseCount !== state.previewBaseCount) return startSmartDim(doc, ids, state.mode as PartStrategy);
  const count = result.added + (result.centerLinesAdded ?? 0);
  if (!count) {
    const message = result.notes.join(' ');
    return {
      nextState: null,
      ...(result.skippedDuplicates > 0 ? { executed: true } : {}),
      logs: result.notes,
      outcome: {
        cmd: 'SMARTDIM',
        summary:
          result.skippedDuplicates > 0 && result.warnings.length === 0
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
    partialSets.set(result.doc.entities, {
      selection: ids,
      baseCount: result.doc.entities.length - count,
      holes: holeCount(result),
      addedHoleCounts: result.addedHoleCounts,
      bounds: result.partBounds,
      layers: result.doc.layers,
      blocks: result.doc.blocks,
    });
  }
  return {
    nextState: null,
    executed: true,
    pushUndo: true,
    undoLabel: 'Smart Dimension',
    selection: new Set(),
    docPatch: (d) => ({
      ...d,
      entities: result.doc.entities,
      layers: result.doc.layers,
      dimStyle: result.doc.dimStyle,
      dimStyles: result.doc.dimStyles,
    }),
    logs: [
      `Smart Dimension: ${counts(result, ', ')}. Check references and other features. Ctrl+Z undoes.`,
      ...result.notes.filter((n) => n.startsWith('SMARTDIM: Placed on layer') || n.startsWith('SMARTDIM: The layer')),
      ...result.warnings,
    ],
    // maal-paa-valgt-lag-01: dimensions off the current layer are shown above the command line with a one-click move.
    ...((o) => (o && result.added ? { outcome: o } : {}))(dimLayerOutcome(doc, 'SMARTDIM', annotationLayerFor(doc, 'dim'))),
  };
}
