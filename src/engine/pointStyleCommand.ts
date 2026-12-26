/**
 * PDMODE and PDSIZE on the command line (tekst-i-drejet-ucs-01): the point style and size with the same numbers as
 * Units & Styles and DXF/DWG files. PDMODE 0 = dot, 1 = nothing, 2 = +, 3 = X, 4 = short line; add 32 for a circle and 64
 * for a square (34 = circle with +). PDSIZE 0 = 5 % of the view, a negative number = that percent of the view, a
 * positive number = drawing units. Enter keeps the current value. One Ctrl+Z gives the previous value back.
 */

import { parseCadInput, type CadDocument } from '@core/index';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

export const PDMODE = 'PDMODE';
export const PDSIZE = 'PDSIZE';

const fmt = (v: number) => String(Number(v.toFixed(6)));

export function tryStartPointStyleCommand(name: string, doc: CadDocument): CommandActionResult | null {
  if (name !== PDMODE && name !== PDSIZE) return null;
  const current = name === PDMODE ? doc.settings.pdmode : doc.settings.pdsize;
  return {
    nextState: {
      name,
      step: 0,
      prompt: `${name} Enter new value for ${name} <${fmt(current)}>:`,
      options: [],
      points: [],
    },
  };
}

export function tryHandlePointStyleInput(state: ActiveCommandState, rawInput: string): CommandActionResult | null {
  if (state.name !== PDMODE && state.name !== PDSIZE) return null;
  const typed = rawInput.trim();
  if (!typed) return { nextState: null };
  const parsed = parseCadInput(typed);
  const value = parsed.kind === 'number' ? parsed.value : NaN;
  if (state.name === PDMODE) {
    if (!Number.isInteger(value) || value < 0 || value > 100) {
      return {
        nextState: state,
        logs: [`PDMODE: Type a whole number from 0 to 100: 0 dot, 1 nothing, 2 +, 3 X, 4 short line. Add 32 for a circle and 64 for a square (34 = circle with +).`],
      };
    }
    return {
      nextState: null,
      docPatch: (d) => ({ ...d, settings: { ...d.settings, pdmode: value } }),
      pushUndo: true,
      undoLabel: 'Point style',
      logs: [`PDMODE set to ${value}.`],
    };
  }
  if (!Number.isFinite(value) || value < -1000 || value > 1e6) {
    return {
      nextState: state,
      logs: [`PDSIZE: Type a number: 0 = 5% of the view, a negative number = percent of the view, a positive number = size in drawing units.`],
    };
  }
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, settings: { ...d.settings, pdsize: value } }),
    pushUndo: true,
    undoLabel: 'Point size',
    logs: [`PDSIZE set to ${fmt(value)}.`],
  };
}

/**
 * Undo and Redo keep the current drawing settings (granular undo), so a PDMODE or PDSIZE step would undo nothing.
 * When the step changed only the settings (the drawing, layers, blocks and sheets are the same objects) and its point
 * style differs, the step's PDMODE and PDSIZE are taken: one Ctrl+Z gives the previous value back, Ctrl+Y the new one.
 */
export function pointStyleAfterHistoryStep(current: CadDocument, step: CadDocument, settings: CadDocument['settings']): CadDocument['settings'] {
  const settingsOnly =
    step.entities === current.entities && step.layers === current.layers && step.blocks === current.blocks && step.layouts === current.layouts;
  if (!settingsOnly) return settings;
  const { pdmode, pdsize } = step.settings;
  if (pdmode === settings.pdmode && pdsize === settings.pdsize) return settings;
  return { ...settings, pdmode, pdsize };
}
