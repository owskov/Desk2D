/** Routes annotation-group command states (see annotatePlacement / annotateDataFlows) for commandRunner. */
import { Point2D } from '@geom/index';
import { CadDocument } from '@core/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';
import { smartDimInput } from './smartDim';
import { BOLTHOLES_CMD, boltHolesInput, boltHolesPoint, boltHolesPreview } from './boltHoles';
import { computePastePlacePreview, handlePastePlaceInput, handlePastePlacePoint, PASTE_PLACE_CMD } from './pastePlacement';
import {
  computeArcTextPreview,
  computeMleaderAlignPreview,
  computePlaceEntitiesPreview,
  computeQdimPreview,
  handleArcTextInput,
  handleArcTextPoint,
  handleDimInspectInput,
  handleMleaderAlignInput,
  handleMleaderAlignPoint,
  handlePlaceEntitiesInput,
  handlePlaceEntitiesPoint,
  handleQdimInput,
  handleQdimPoint,
  PLACE_ENTITIES_CMD,
} from './annotatePlacement';
import {
  computeDimAutoSpacePreview,
  computeStrokeFontPreview,
  handleDimAutoSpaceInput,
  computeWorksheetPreview,
  handleStrokeFontInput,
  handleWorksheetFilterInput,
} from './annotateDataFlows';
import { handleUnderlayInput, handleUnderlayPoint, underlayPlacementPreview } from './underlayPlacement';

// ---------------------------------------------------------------------------------------------
// Dispatchers (called by commandRunner before the generic handlers)
// ---------------------------------------------------------------------------------------------

export function tryHandleAnnotatePoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument, pickTol: number): CommandActionResult | null {
  if (state.pointModifier) return null;
  if (state.name === PLACE_ENTITIES_CMD) return handlePlaceEntitiesPoint(state, worldPt, doc);
  if (state.underlay) return handleUnderlayPoint(state, worldPt, doc);
  if (state.name === PASTE_PLACE_CMD) return handlePastePlacePoint(state, worldPt);
  if (state.name === BOLTHOLES_CMD && state.step === 0) return boltHolesPoint(state, worldPt, doc, pickTol);
  if (state.name === 'QDIM' && state.step === 1) return handleQdimPoint(state, worldPt, doc);
  if (state.name === 'MLEADERALIGN' && state.step === 1) return handleMleaderAlignPoint(state, worldPt, doc);
  if (state.name === 'ARCTEXT') return handleArcTextPoint(state, worldPt, doc, pickTol);
  return null;
}

export function tryHandleAnnotateInput(state: ActiveCommandState, rawInput: string, doc: CadDocument, cursorWorld: Point2D | null): CommandActionResult | null {
  if (state.name === 'SMARTDIM' && state.step === 0) return smartDimInput(state, rawInput, doc);
  if (state.name === BOLTHOLES_CMD && state.step === 0) return boltHolesInput(state, rawInput, doc);
  if (state.name === PLACE_ENTITIES_CMD) return handlePlaceEntitiesInput(state, rawInput, doc, cursorWorld);
  if (state.underlay) return handleUnderlayInput(state, rawInput, doc, cursorWorld);
  if (state.name === PASTE_PLACE_CMD) return handlePastePlaceInput(state, rawInput, doc, cursorWorld);
  if (state.name === 'QDIM' && state.step === 1) return handleQdimInput(state, rawInput, doc, cursorWorld);
  if (state.name === 'DIMINSPECT' && state.step === 1) return handleDimInspectInput(state, rawInput, doc);
  if (state.name === 'MLEADERALIGN' && state.step === 1) return handleMleaderAlignInput(state, rawInput, doc, cursorWorld);
  if (state.name === 'ARCTEXT') return handleArcTextInput(state, rawInput, doc);
  if (state.name === 'STROKEFONT' && state.step === 1) return handleStrokeFontInput(state, rawInput, doc);
  if (state.name === 'DIMAUTOSPACE' && state.step === 0) return handleDimAutoSpaceInput(state, rawInput, doc);
  return handleWorksheetFilterInput(state, rawInput, doc);
}

/** Previews that do not depend on the cursor, shown even while the mouse is off the canvas. */
export function tryComputeCursorFreeAnnotatePreview(state: ActiveCommandState, doc: CadDocument): CommandPreview | null {
  if (state.name === BOLTHOLES_CMD && state.step === 0) return boltHolesPreview(state);
  if (state.name === 'SMARTDIM' && state.step === 0) return computeDimAutoSpacePreview(state);
  if (state.name === 'ARCTEXT') return computeArcTextPreview(state, doc);
  if (state.name === 'STROKEFONT' && state.step === 1) return computeStrokeFontPreview(state, doc);
  if (state.name === 'DIMAUTOSPACE' && state.step === 0) return computeDimAutoSpacePreview(state);
  return null;
}

export function tryComputeAnnotatePreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview | null {
  if (state.name === BOLTHOLES_CMD && state.step === 0) return boltHolesPreview(state);
  if (state.name === 'SMARTDIM' && state.step === 0) return computeDimAutoSpacePreview(state);
  if (state.name === PLACE_ENTITIES_CMD) return computePlaceEntitiesPreview(state, cursor, doc);
  if (state.underlay) return underlayPlacementPreview(state, cursor, doc);
  if (state.name === PASTE_PLACE_CMD) return computePastePlacePreview(state, cursor);
  if (state.name === 'QDIM' && state.step === 1) return computeQdimPreview(state, cursor, doc);
  if (state.name === 'MLEADERALIGN' && state.step === 1) return computeMleaderAlignPreview(state, cursor, doc);
  if (state.name === 'ARCTEXT') return computeArcTextPreview(state, doc);
  if (state.name === 'STROKEFONT' && state.step === 1) return computeStrokeFontPreview(state, doc);
  if (state.name === 'DIMAUTOSPACE' && state.step === 0) return computeDimAutoSpacePreview(state);
  return computeWorksheetPreview(state, cursor, doc);
}
