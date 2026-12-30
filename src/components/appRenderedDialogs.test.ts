// proeve-work-not-lost-01: a dialog App.tsx draws itself must be on APP_RENDERED_DIALOGS, or the shared dialog host
// also draws an empty dialog behind it that takes the keyboard focus. Suite 08 app_dialog_focus checks it in the browser.
import { describe, expect, it } from 'vitest';
import { APP_RENDERED_DIALOGS, isAppRenderedDialog } from './appRenderedDialogs';

// node:fs without Node typings in the app's tsconfig (as in DrawingOpenNotice.dwg.test.ts).
const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: URL, enc: 'utf8') => string };
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const app = read('../App.tsx');
const host = read('./Dialogs.tsx');
const ids = (text: string, pattern: RegExp) => new Set(Array.from(text.matchAll(pattern), (m) => m[1]));

// <SaveAsDialog open={dialog === 'saveAs'} …/>, {dialog === 'nesting' && (…)}, {(dialog === 'engrave' || engraveParked) && (…)}
const drawnByApp = new Set([
  ...ids(app, /\bopen=\{dialog === '(\w+)'\}/g),
  ...ids(app, /\{\(?dialog === '(\w+)'(?:\s*\|\|\s*\w+)?\)?\s*&&\s*\(/g),
  // Cutting tools wait for the outline choice. A parked Laser Studio also stays mounted.
  ...ids(app, /!offerOutlines && dialog === '(\w+)'\)*\s*&&\s*\(/g),
]);
// {dialog === 'plot' && (…)} inside the host card, and every dialog of V3_DIALOG_SET.
const v3 = host.match(/const V3_DIALOG_SET = new Set<string>\(\[([\s\S]*?)\]\)/)?.[1] ?? '';
const drawnByHost = new Set([...ids(host, /\{dialog === '(\w+)' &&/g), ...ids(v3, /'(\w+)'/g)]);
// A tool id (find, calc, views…) opens a docked tool panel instead of a dialog (App.tsx openModal → openToolPanel).
const toolPanels = ids(read('./ToolDock.tsx').match(/TOOL_PANEL_IDS[^=]*= new Set<\w+>\(\[([\s\S]*?)\]\)/)?.[1] ?? '', /'(\w+)'/g);
const union = host.match(/export type ActiveDialog =([\s\S]*?);/)?.[1] ?? '';
const declared = ids(union, /'(\w+)'/g);
const listed = new Set<string>(APP_RENDERED_DIALOGS);

describe('dialogs App draws itself', () => {
  it('finds the dialogs in the source (the patterns still match)', () => {
    expect([...drawnByApp]).toEqual(expect.arrayContaining(['renameDrawing', 'saveAs', 'batchExport', 'nesting', 'engrave', 'laserClean', 'camStudio', 'aiToLaser']));
    expect([...drawnByHost]).toEqual(expect.arrayContaining(['plot', 'help', 'feedback', 'parameters']));
    expect(declared.size).toBeGreaterThan(20);
    expect([...toolPanels]).toContain('find');
  });

  it('lists every dialog App draws, so the host draws no second, empty one behind it', () => {
    expect([...drawnByApp].filter((d) => !listed.has(d))).toEqual([]);
  });

  it('lists only dialogs App draws and the host does not', () => {
    expect([...listed].filter((d) => !drawnByApp.has(d))).toEqual([]);
    expect([...listed].filter((d) => drawnByHost.has(d))).toEqual([]);
  });

  it('draws every declared dialog somewhere', () => {
    expect([...declared].filter((d) => !drawnByHost.has(d) && !listed.has(d) && !toolPanels.has(d))).toEqual([]);
  });

  it('answers for the host', () => {
    expect(isAppRenderedDialog('renameDrawing')).toBe(true);
    expect(isAppRenderedDialog('plot')).toBe(false);
    expect(isAppRenderedDialog(null)).toBe(false);
  });
});
