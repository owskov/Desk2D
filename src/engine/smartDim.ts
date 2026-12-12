import { autoDimensionDocument } from '../libs/core/partDimensions';
import type { PartStrategy } from '../libs/core/partLayout';
import { resolveDimStyle, type CadDocument } from '@core/index';
import { createVerbFirstPickState } from './annotatePlacement';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

export function startSmartDim(doc: CadDocument, ids: ReadonlySet<string>, strategy: PartStrategy = 'auto'): CommandActionResult {
  const selection = ids.size ? ids : undefined;
  const plan = autoDimensionDocument(doc, { strategy, selection });
  const count = plan.added + (plan.centerLinesAdded ?? 0);
  if (!count) {
    const message = plan.notes.join(' ');
    if (!plan.overall && doc.activeSpace === 'model') {
      return createVerbFirstPickState('SMARTDIM', 'one part including its holes', message);
    }
    return { nextState: null, logs: [`Smart Dimension: ${message}`] };
  }
  const ghost = plan.doc.entities.slice(-count).map(e => e.type === 'dimension'
    ? { ...e, dimScale: resolveDimStyle(e, plan.doc).textHeight * resolveDimStyle(e, plan.doc).scale / doc.dimStyle.textHeight } : e);
  const scope = selection ? `${selection.size} selected` : 'all visible geometry';
  return {
    logs: plan.warnings,
    nextState: {
      name: 'SMARTDIM', step: 0, mode: strategy, points: [], entityIds: [...ids], pendingEntities: ghost,
      prompt: `Smart Dimension · ${scope} · ${strategy} · ${plan.added} dimensions · ${plan.centerLinesAdded ?? 0} centre lines. ${plan.warnings[0] ?? 'Check the preview.'}`,
      options: [
        { label: 'Apply', keyword: 'APPLY' },
        { label: 'Pick part', keyword: 'PICK' },
        { label: 'Baseline', keyword: 'BASELINE' },
        { label: 'Chain', keyword: 'CHAIN' },
        { label: 'Cancel', keyword: 'CANCEL' },
      ],
    },
  };
}

export function smartDimInput(state: ActiveCommandState, input: string, doc: CadDocument): CommandActionResult {
  const keyword = input.trim().toUpperCase();
  const ids = new Set(state.entityIds);
  if (keyword === 'CANCEL') return { nextState: null, logs: ['Smart Dimension cancelled.'] };
  if (keyword === 'PICK') return createVerbFirstPickState('SMARTDIM', 'one part including its holes');
  if (keyword === 'BASELINE' || keyword === 'CHAIN' || keyword === 'AUTO') {
    return startSmartDim(doc, ids, keyword.toLowerCase() as PartStrategy);
  }
  if (keyword !== 'APPLY') return { nextState: state, logs: ['Choose Apply, Pick part, Baseline, Chain or Cancel.'] };
  const result = autoDimensionDocument(doc, { strategy: state.mode as PartStrategy, selection: ids.size ? ids : undefined });
  const count = result.added + (result.centerLinesAdded ?? 0);
  if (!count) return { nextState: null, logs: result.notes };
  return {
    nextState: null, executed: true, pushUndo: true, zoomAction: 'extents',
    selection: new Set(result.doc.entities.slice(-count).map(e => e.id)),
    docPatch: d => ({ ...d, entities: result.doc.entities, layers: result.doc.layers, dimStyle: result.doc.dimStyle,
      dimStyles: result.doc.dimStyles }),
    logs: [`Smart Dimension: ${result.added} dimensions, ${result.centerLinesAdded ?? 0} centre lines. Check references and other features. Ctrl+Z undoes.`, ...result.warnings],
  };
}
