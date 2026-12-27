/**
 * script-svar-01 point 2: -VIEW, -DIMSTYLE and -UNITS in a script. Saved views are the same as the View dialog's,
 * dimension styles the same as the Styles panel's; -UNITS sets the number of decimals and says what Desk2D keeps.
 */
import type { Point2D } from '@geom/index';
import { createId, tableNameKey, type CadDocument, type DimStyle, type NamedView } from '@core/index';
import type { ActiveCommandState } from './commandRunner';
import { askRes, fmt, invalidAnswer, isEnter, keyword, nameMatcher, notInDrawing, numberOf, pointOf, unavailable, validName, yesNo, type Res, type ScriptDashHandler, type ScriptDashPayload } from './scriptDashPrompts';

function viewInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  if (sd.key === 'option') {
    const t = raw.trim();
    if (t === '?') return askRes(name, 'list', 'Enter view name(s) to list', {}, '*');
    const opt = keyword(raw, ['Delete', 'Restore', 'Save', 'Window', 'Orthographic', 'sEttings']);
    if (!opt) return invalidAnswer(state, raw);
    if (opt === 'Orthographic' || opt === 'sEttings') return unavailable(state, t);
    if (opt === 'Save') return askRes(name, 'save', 'Enter view name to save', {});
    if (opt === 'Window') return askRes(name, 'windowName', 'Enter view name to save', {});
    if (opt === 'Restore') return askRes(name, 'restore', 'Enter view name to restore', {});
    return askRes(name, 'delete', 'Enter view name(s) to delete', {});
  }
  const viewName = raw.trim();
  const find = (n: string): NamedView | undefined => doc.namedViews.find((v) => tableNameKey(v.name) === tableNameKey(n));
  switch (sd.key) {
    case 'list': {
      const m = nameMatcher(isEnter(raw) ? '*' : viewName);
      const names = doc.namedViews.filter((v) => m(v.name)).map((v) => `"${v.name}"`);
      return { nextState: null, logs: [`VIEW: ${names.length ? `Saved views: ${names.join(', ')}.` : 'No saved views.'}`] };
    }
    case 'save':
      return saveView(viewName, { ...doc.camera }, doc, state);
    case 'windowName':
      if (!validName(viewName)) return invalidAnswer(state, raw);
      return askRes(name, 'window1', 'Specify first corner', { view: viewName });
    case 'window1': {
      const p = pointOf(raw, doc);
      if (!p) return invalidAnswer(state, raw);
      return askRes(name, 'window2', 'Specify opposite corner', { ...sd.data, c1: p });
    }
    case 'window2': {
      const c1 = sd.data.c1 as Point2D;
      const p = pointOf(raw, doc, c1);
      if (!p) return invalidAnswer(state, raw);
      const w = Math.abs(p.x - c1.x);
      const h = Math.abs(p.y - c1.y);
      if (w < 1e-9 && h < 1e-9) return invalidAnswer(state, raw);
      // The window fills the current view's screen as ZOOM W does: the zoom that fits it in the view saved now.
      const viewSpan = Math.max(1e-9, 1000 / Math.max(1e-12, doc.camera.zoom));
      const zoom = doc.camera.zoom * Math.min(viewSpan / Math.max(w, 1e-9), viewSpan / Math.max(h, 1e-9));
      return saveView(sd.data.view as string, { x: (c1.x + p.x) / 2, y: (c1.y + p.y) / 2, zoom }, doc, state);
    }
    case 'restore': {
      const v = find(viewName);
      if (!v) return notInDrawing(state, 'View', viewName);
      return { nextState: null, docPatch: (d) => ({ ...d, camera: { ...v.camera } }), pushUndo: false, logs: [`VIEW: Restored view "${v.name}".`] };
    }
    case 'delete': {
      const m = nameMatcher(viewName);
      const gone = doc.namedViews.filter((v) => m(v.name));
      if (gone.length === 0) return notInDrawing(state, 'View', viewName);
      const ids = new Set(gone.map((v) => v.id));
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, namedViews: d.namedViews.filter((v) => !ids.has(v.id)) }),
        pushUndo: true,
        logs: [`VIEW: Deleted ${gone.map((v) => `"${v.name}"`).join(', ')}.`],
      };
    }
    default:
      return invalidAnswer(state, raw);
  }
}

function saveView(viewName: string, camera: NamedView['camera'], doc: CadDocument, state: ActiveCommandState): Res {
  if (!validName(viewName)) return invalidAnswer(state, viewName);
  const existing = doc.namedViews.find((v) => tableNameKey(v.name) === tableNameKey(viewName));
  const nv: NamedView = { id: existing?.id ?? createId('view'), name: existing?.name ?? viewName, camera };
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, namedViews: existing ? d.namedViews.map((v) => (v.id === nv.id ? nv : v)) : [...d.namedViews, nv] }),
    pushUndo: true,
    logs: [`VIEW: Saved named view "${nv.name}".`],
  };
}

function dimStyleInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  const all: DimStyle[] = doc.dimStyles?.length ? doc.dimStyles : [doc.dimStyle];
  const find = (n: string) => all.find((s) => tableNameKey(s.name) === tableNameKey(n));
  if (sd.key === 'option') {
    const t = raw.trim();
    if (t === '?') return { nextState: null, logs: [`DIMSTYLE: ${all.map((s) => s.name).join(', ')}`] };
    const opt = isEnter(raw) ? 'Restore' : keyword(raw, ['ANnotative', 'Save', 'Restore', 'STatus', 'Variables', 'Apply']);
    if (!opt) return invalidAnswer(state, raw);
    if (opt === 'Save') return askRes(name, 'save', 'Enter name for new dimension style or [?]', {});
    if (opt === 'Restore') return askRes(name, 'restore', 'Enter a dimension style name or [?]', {});
    if (opt === 'STatus') {
      const s = doc.dimStyle;
      return { nextState: null, logs: [`DIMSTYLE: "${s.name}" — text height ${fmt(s.textHeight)}, arrow size ${fmt(s.arrowSize)}, ${s.precision} decimals, scale ${fmt(s.scale)}.`] };
    }
    return unavailable(state, t);
  }
  const styleName = raw.trim();
  if (sd.key === 'save') {
    if (!validName(styleName)) return invalidAnswer(state, raw);
    const existing = find(styleName);
    if (existing) return askRes(name, 'overwrite', `That name is already in use, redefine it? [Yes/No]`, { name: existing.name }, 'N');
    return saveDimStyle(styleName, doc, all, false);
  }
  if (sd.key === 'overwrite') {
    const yes = yesNo(raw, false);
    if (yes === null) return invalidAnswer(state, raw);
    if (!yes) return { nextState: null, logs: [`DIMSTYLE: "${sd.data.name as string}" was not changed.`] };
    return saveDimStyle(sd.data.name as string, doc, all, true);
  }
  if (sd.key === 'restore') {
    const s = find(styleName);
    if (!s) return notInDrawing(state, 'Dimension style', styleName);
    return { nextState: null, docPatch: (d) => ({ ...d, dimStyle: { ...s } }), pushUndo: true, logs: [`DIMSTYLE: Current dimension style: "${s.name}".`] };
  }
  return invalidAnswer(state, raw);
}

/** The current settings saved under a name and made current, as the Styles panel's New does. */
function saveDimStyle(styleName: string, doc: CadDocument, all: DimStyle[], overwrite: boolean): Res {
  const style: DimStyle = { ...doc.dimStyle, name: styleName };
  const others = overwrite ? all.filter((s) => tableNameKey(s.name) !== tableNameKey(styleName)) : all;
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, dimStyles: [...others, style], dimStyle: style }),
    pushUndo: true,
    logs: [`DIMSTYLE: Saved the current settings as "${styleName}", now the current dimension style.`],
  };
}

function unitsInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  const d = sd.data;
  const intIn = (lo: number, hi: number, def: number): number | null => {
    if (isEnter(raw)) return def;
    const v = numberOf(raw);
    return v !== null && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
  };
  switch (sd.key) {
    case 'format': {
      const v = intIn(1, 5, 2);
      if (v === null) return invalidAnswer(state, raw);
      // Desk2D shows lengths as decimals; the other formats are read but the numbers stay decimal.
      return askRes(name, 'digits', 'Enter number of digits to right of decimal point (0 to 8)', { format: v }, String(doc.settings.precision));
    }
    case 'digits': {
      const v = intIn(0, 8, doc.settings.precision);
      if (v === null) return invalidAnswer(state, raw);
      return askRes(name, 'angleFormat', 'Enter choice, 1 to 5 (1 Decimal degrees, 2 Degrees/minutes/seconds, 3 Grads, 4 Radians, 5 Surveyor)', { ...d, digits: v }, '1');
    }
    case 'angleFormat': {
      const v = intIn(1, 5, 1);
      if (v === null) return invalidAnswer(state, raw);
      return askRes(name, 'angleDigits', 'Enter number of fractional places for display of angles (0 to 8)', { ...d, angleFormat: v }, '0');
    }
    case 'angleDigits': {
      const v = intIn(0, 8, 0);
      if (v === null) return invalidAnswer(state, raw);
      return askRes(name, 'angleBase', 'Enter direction for angle 0', { ...d, angleDigits: v }, '0');
    }
    case 'angleBase': {
      const v = isEnter(raw) ? 0 : numberOf(raw, true);
      if (v === null) return invalidAnswer(state, raw);
      return askRes(name, 'clockwise', 'Measure angles clockwise? [Yes/No]', { ...d, angleBase: v }, 'N');
    }
    case 'clockwise': {
      const yes = yesNo(raw, false);
      if (yes === null) return invalidAnswer(state, raw);
      const notes: string[] = [];
      if ((d.format as number) !== 2) notes.push('UNITS: Desk2D shows lengths as decimals.');
      if ((d.angleFormat as number) !== 1 || (d.angleBase as number) !== 0 || yes) notes.push('UNITS: Desk2D measures angles in decimal degrees from east, counterclockwise.');
      const digits = d.digits as number;
      return {
        nextState: null,
        docPatch: digits !== doc.settings.precision ? (doc2) => ({ ...doc2, settings: { ...doc2.settings, precision: digits } }) : undefined,
        pushUndo: digits !== doc.settings.precision,
        logs: [`UNITS: ${digits} decimal place${digits === 1 ? '' : 's'}.`, ...notes],
      };
    }
    default:
      return invalidAnswer(state, raw);
  }
}

export const SCRIPT_DASH_VIEW: ScriptDashHandler = {
  start: (name) => askRes(name, 'option', 'Enter an option [?/Delete/Restore/Save/Window]', {}),
  input: viewInput,
};

export const SCRIPT_DASH_DIMSTYLE: ScriptDashHandler = {
  start: (name) => askRes(name, 'option', 'Enter a dimension style option [Save/Restore/STatus/?]', {}, 'Restore'),
  input: dimStyleInput,
};

export const SCRIPT_DASH_UNITS: ScriptDashHandler = {
  start: (name) => askRes(name, 'format', 'Enter choice, 1 to 5 (1 Scientific, 2 Decimal, 3 Engineering, 4 Architectural, 5 Fractional)', {}, '2'),
  input: unitsInput,
};
