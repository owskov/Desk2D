// saveas-kommando-forkert-fane-01 (#176): Save As must never open without the tab it saves.
// Before the fix, SAVEAS / SA on the command line opened the dialog through openModal('saveAs') without a tab,
// so it saved the tab Save As was last opened for, or nothing ("The drawing was closed").
// These checks keep every way in on the single function that takes the tab (Suite 08 saveas_active_tab drives it).
import { beforeAll, describe, expect, it } from 'vitest';

let app = '';
let dialogs = '';
beforeAll(async () => {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (file: URL, encoding: 'utf8') => string;
  };
  app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
  dialogs = readFileSync(new URL('./components/Dialogs.tsx', import.meta.url), 'utf8');
});

/** Body of `const name = useCallback(` up to the matching closing parenthesis. */
function callbackBody(name: string): string {
  const start = app.indexOf(`const ${name} = useCallback(`);
  expect(start, `${name} must exist`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = app.indexOf('(', start); i < app.length; i++) {
    if (app[i] === '(') depth++;
    else if (app[i] === ')' && --depth === 0) return app.slice(start, i + 1);
  }
  throw new Error(`${name} has no end`);
}

describe('Save As always has a target tab (#176)', () => {
  it('openModal cannot open Save As: its type leaves it out', () => {
    expect(dialogs).toMatch(/export type ModalDialog = Exclude<ActiveDialog, 'saveAs'>;/);
    expect(callbackBody('openModal')).toMatch(/^const openModal = useCallback\(\s*\(dlg: ModalDialog\b/);
  });

  it('only openSaveAsFor, which takes the tab, sets the Save As dialog', () => {
    const opens = app.match(/setDialog\(\s*'saveAs'\s*\)/g) ?? [];
    expect(opens).toHaveLength(1);
    const body = callbackBody('openSaveAsFor');
    expect(body).toMatch(/\(tabId: string\)/);
    expect(body).toMatch(/setSaveAsTabId\(tabId\)/);
    expect(body).toMatch(/setDialog\('saveAs'\)/);
    // No function-form setDialog may produce 'saveAs' either.
    expect(app).not.toMatch(/setDialog\(\([^)]*\)\s*=>[^;]*'saveAs'/);
  });

  it('command results, resumed commands and the Ribbon open dialogs through openDialog, which uses the active tab', () => {
    const body = callbackBody('openDialog');
    expect(body).toMatch(/if \(dlg === 'saveAs'\) openSaveAsFor\(activeTabIdRef\.current\)/);
    expect(app).not.toMatch(/openModal\(\s*(res|back)\.openDialog/);
    expect(app).toMatch(/openDialog\(res\.openDialog, res\.dialogTab\)/);
    expect(app).toMatch(/openDialog\(back\.openDialog, back\.dialogTab\)/);
    expect(app).toMatch(/onOpenDialog=\{\(dlg, tab\) => openDialog\(dlg, tab\)\}/);
  });

  it('menu, shortcut and tab menu go through openSaveAsFor', () => {
    expect(callbackBody('handleOpenSaveAs')).toMatch(/openSaveAsFor\(target\.tabId\)/);
  });

  it('"The drawing was closed" is only written when the chosen tab is gone', () => {
    const body = callbackBody('handleSaveAsConfirm');
    expect(body).toMatch(/const targetTab = saveAsTabId \? tabsRef\.current\.find\(\(t\) => t\.tabId === saveAsTabId\) : undefined;/);
    expect(body).toMatch(/saveAsTabId \? 'SAVEAS cancelled\. The drawing was closed\.' : /);
    expect(app.match(/The drawing was closed/g)).toHaveLength(1);
  });
});
