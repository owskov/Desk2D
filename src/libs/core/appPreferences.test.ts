import { describe, expect, it } from 'vitest';
import tauriConf from '../../../src-tauri/tauri.conf.json';
import installerHooksText from '../../../src-tauri/nsis/installer-hooks.nsh?raw';
import {
  clearRecentSymbolIds,
  COMMAND_LEARNING_HINTS_STORAGE_KEY,
  createBlankDocument,
  DEFAULT_APP_PROMPT_SUPPRESSED_KEY,
  DEFAULT_DRAWING_FORMAT_FALLBACK,
  DEFAULT_DRAWING_FORMAT_STORAGE_KEY,
  extractDroppedFiles,
  FileAssociationStatusResponse,
  formatDrawingFileName,
  getTauriInvoke,
  hasFileDragPayload,
  HIDDEN_RIBBON_TABS_STORAGE_KEY,
  MAX_RECENT_SYMBOLS,
  normalizeDefaultDrawingFormat,
  normalizeFileAssociationStatus,
  normalizeHiddenRibbonTabs,
  PreferenceStorageLike,
  readCommandLearningHints,
  readDefaultDrawingFormat,
  readPure2DImports,
  writePure2DImports,
  readHiddenRibbonTabs,
  readRecentSymbolIds,
  readSuppressDefaultAppPrompt,
  RECENT_SYMBOLS_STORAGE_KEY,
  recordRecentSymbolIds,
  resolveCommandName,
  resolveDrawingFileFormat,
  setRibbonTabVisibility,
  shouldPromptForDefaultApps,
  writeCommandLearningHints,
  writeDefaultDrawingFormat,
  writeHiddenRibbonTabs,
  writeSuppressDefaultAppPrompt,
} from './index';
import { startCommand } from '../../engine/commandRunner';

function makeMemoryStorage(): PreferenceStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('appPreferences & NEW / OPTIONS commands', () => {
  it('defaults to lossless f2d when storage is empty, missing, or invalid (owner choice A, 23/12)', () => {
    const store = makeMemoryStorage();
    expect(DEFAULT_DRAWING_FORMAT_FALLBACK).toBe('f2d');
    expect(readDefaultDrawingFormat(null)).toBe('f2d');
    expect(readDefaultDrawingFormat(store)).toBe('f2d');

    store.setItem(DEFAULT_DRAWING_FORMAT_STORAGE_KEY, 'pdf');
    expect(readDefaultDrawingFormat(store)).toBe('f2d');

    const throwingStore: PreferenceStorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(readDefaultDrawingFormat(throwingStore)).toBe('f2d');
    expect(writeDefaultDrawingFormat('dxf', throwingStore)).toBe('dxf');
  });

  it('keeps a default format the user chose in Settings, including dwg', () => {
    for (const chosen of ['dwg', 'dxf', 'f2d'] as const) {
      const store = makeMemoryStorage();
      store.setItem(DEFAULT_DRAWING_FORMAT_STORAGE_KEY, chosen);
      expect(readDefaultDrawingFormat(store)).toBe(chosen);
    }
  });

  it('gives a new drawing an .f2d name and save format, while opened DWG/DXF files keep theirs', () => {
    const fallback = readDefaultDrawingFormat(makeMemoryStorage());
    const newName = formatDrawingFileName('Drawing1', fallback);
    expect(newName).toBe('Drawing1.f2d');
    expect(resolveDrawingFileFormat(newName, fallback)).toBe('f2d');
    expect(resolveDrawingFileFormat(undefined, fallback)).toBe('f2d');
    expect(resolveDrawingFileFormat('Customer.dwg', fallback)).toBe('dwg');
    expect(resolveDrawingFileFormat('Customer.dxf', fallback)).toBe('dxf');
  });

  it('persists and normalizes dwg, dxf, and f2d default formats', () => {
    const store = makeMemoryStorage();
    expect(writeDefaultDrawingFormat('dxf', store)).toBe('dxf');
    expect(readDefaultDrawingFormat(store)).toBe('dxf');

    expect(writeDefaultDrawingFormat('f2d', store)).toBe('f2d');
    expect(readDefaultDrawingFormat(store)).toBe('f2d');

    expect(writeDefaultDrawingFormat('dwg', store)).toBe('dwg');
    expect(readDefaultDrawingFormat(store)).toBe('dwg');

    expect(normalizeDefaultDrawingFormat('.DXF')).toBe('dxf');
    expect(normalizeDefaultDrawingFormat('  .DWG ')).toBe('dwg');
    expect(normalizeDefaultDrawingFormat('F2D')).toBe('f2d');
    expect(normalizeDefaultDrawingFormat(undefined)).toBe('f2d');
  });

  it('resolves save format from tab filename and falls back to configured default', () => {
    expect(resolveDrawingFileFormat('Drawing1.dwg', 'dxf')).toBe('dwg');
    expect(resolveDrawingFileFormat('Drawing2.DXF', 'dwg')).toBe('dxf');
    expect(resolveDrawingFileFormat('Project.f2d', 'dwg')).toBe('f2d');
    expect(resolveDrawingFileFormat('Legacy.json', 'dwg')).toBe('f2d');
    expect(resolveDrawingFileFormat('Imported.pdf', 'dxf')).toBe('dxf');
    expect(resolveDrawingFileFormat(undefined, 'dxf')).toBe('dxf');
    expect(resolveDrawingFileFormat(undefined, 'dwg')).toBe('dwg');
  });

  it('formats drawing filenames cleanly without duplicating extensions', () => {
    expect(formatDrawingFileName('Drawing1', 'dwg')).toBe('Drawing1.dwg');
    expect(formatDrawingFileName('Drawing2', 'dxf')).toBe('Drawing2.dxf');
    expect(formatDrawingFileName('Drawing3', 'f2d')).toBe('Drawing3.f2d');
    expect(formatDrawingFileName('FloorPlan.dwg', 'dxf')).toBe('FloorPlan.dxf');
    expect(formatDrawingFileName('Part.F2D', 'dwg')).toBe('Part.dwg');
    expect(formatDrawingFileName('   ', 'dxf')).toBe('Drawing1.dxf');
  });

  it('resolves and executes NEW / QNEW and OPTIONS / SETTINGS commands', () => {
    expect(resolveCommandName('NEW')).toBe('NEW');
    expect(resolveCommandName('QNEW')).toBe('NEW');
    expect(resolveCommandName('OPTIONS')).toBe('OPTIONS');
    expect(resolveCommandName('OP')).toBe('OPTIONS');
    expect(resolveCommandName('SETTINGS')).toBe('OPTIONS');
    expect(resolveCommandName('PREFERENCES')).toBe('OPTIONS');

    const doc = createBlankDocument('Drawing1', 'mm');
    const newRes = startCommand('NEW', doc, new Set());
    expect(newRes.nextState).toBeNull();
    expect(newRes.exportAction).toBe('new');

    const optRes = startCommand('OPTIONS', doc, new Set());
    expect(optRes.nextState).toBeNull();
    expect(optRes.openDialog).toBe('units');

    expect(resolveCommandName('DEFAULTAPPS')).toBe('DEFAULTAPPS');
    expect(resolveCommandName('FILEASSOC')).toBe('DEFAULTAPPS');
    expect(resolveCommandName('ASSOCIATE')).toBe('DEFAULTAPPS');
    const daRes = startCommand('DEFAULTAPPS', doc, new Set());
    expect(daRes.nextState).toBeNull();
    expect(daRes.openDialog).toBe('defaultApps');
  });

  it('persists default-app startup prompt suppression flag safely', () => {
    const store = makeMemoryStorage();
    expect(readSuppressDefaultAppPrompt(null)).toBe(false);
    expect(readSuppressDefaultAppPrompt(store)).toBe(false);

    expect(writeSuppressDefaultAppPrompt(true, store)).toBe(true);
    expect(store.getItem(DEFAULT_APP_PROMPT_SUPPRESSED_KEY)).toBe('1');
    expect(readSuppressDefaultAppPrompt(store)).toBe(true);

    expect(writeSuppressDefaultAppPrompt(false, store)).toBe(false);
    expect(store.getItem(DEFAULT_APP_PROMPT_SUPPRESSED_KEY)).toBe('0');
    expect(readSuppressDefaultAppPrompt(store)).toBe(false);
  });

  it('decides accurately when to prompt for default apps on startup and normalizes bridge payloads', () => {
    const partial: FileAssociationStatusResponse = normalizeFileAssociationStatus({
      supported: true,
      platform: 'windows',
      items: [
        { ext: '.dwg', isDefault: false, registered: false, currentHandler: 'AutoCADLT.Drawing.26', userChoiceLocked: false },
        { ext: '.f2d', isDefault: true, registered: true, currentHandler: 'Free2dCad.f2d', userChoiceLocked: false },
        { ext: '.exe', isDefault: false }, // disallowed extension must be filtered out
      ],
    });
    expect(partial.items).toHaveLength(2);
    expect(partial.items.map((i) => i.ext)).toEqual(['.dwg', '.f2d']);

    // Keeps prompting when not suppressed and at least one extension is not default
    expect(shouldPromptForDefaultApps(partial, false)).toBe(true);
    // Stops prompting once user ticks the "Don't ask again" checkbox
    expect(shouldPromptForDefaultApps(partial, true)).toBe(false);
    // Does not prompt when unsupported (plain hosted web)
    expect(shouldPromptForDefaultApps({ supported: false, items: [] }, false)).toBe(false);
    // Does not prompt when all supported extensions are already default
    const allDefault: FileAssociationStatusResponse = {
      supported: true,
      items: partial.items.map((it) => ({ ...it, isDefault: true })),
    };
    expect(shouldPromptForDefaultApps(allDefault, false)).toBe(false);

    // Respects installer-time decline so first launch does not immediately re-prompt
    const declined = normalizeFileAssociationStatus({
      supported: true,
      platform: 'windows',
      installerDeclined: true,
      items: [{ ext: '.dwg', isDefault: false, registered: true, currentHandler: 'AutoCAD', userChoiceLocked: false }],
    });
    expect(declined.installerDeclined).toBe(true);
    expect(shouldPromptForDefaultApps(declined, false)).toBe(false);
  });

  it('detects Tauri IPC invoke bridge cleanly and returns null in browser contexts', () => {
    const fakeInvoke = async () => ({ supported: true, items: [] });
    expect(getTauriInvoke({ __TAURI_INTERNALS__: { invoke: fakeInvoke } })).toBe(fakeInvoke);
    expect(getTauriInvoke({})).toBeNull();
    expect(getTauriInvoke(null)).toBeNull();
  });

  it('extracts dropped DWG/CAD files cleanly and skips dropped folders', () => {
    const dwgFile = new File([new Uint8Array([0x41, 0x43, 0x31, 0x30, 0x33, 0x32])], 'Plan.dwg');
    const dxfFile = new File(['0\nEOF\n'], 'Detail.dxf');

    // Standard DataTransfer.files fallback
    expect(hasFileDragPayload({ types: ['Files'], files: [dwgFile] })).toBe(true);
    expect(hasFileDragPayload({ types: ['text/plain'], files: [] })).toBe(false);
    expect(extractDroppedFiles({ files: [dwgFile, dxfFile] })).toEqual({
      files: [dwgFile, dxfFile],
      skippedDirectories: [],
    });

    // DataTransfer.items with a mix of a DWG file and a dropped folder
    const mixed = extractDroppedFiles({
      types: ['Files'],
      items: [
        {
          kind: 'file',
          webkitGetAsEntry: () => ({ isDirectory: true, name: 'DrawingsFolder' }),
          getAsFile: () => new File([], 'DrawingsFolder'),
        },
        {
          kind: 'file',
          webkitGetAsEntry: () => ({ isDirectory: false, name: 'Plan.dwg' }),
          getAsFile: () => dwgFile,
        },
        {
          kind: 'string',
          getAsFile: () => null,
        },
      ],
    });
    expect(mixed.files).toEqual([dwgFile]);
    expect(mixed.skippedDirectories).toEqual(['DrawingsFolder']);
  });

  it('keeps Tauri desktop config configured for HTML5 file drag-drop and interactive NSIS DWG association prompt', () => {
    // Main window must disable Tauri's native drag-drop interceptor so WebView2 delivers Explorer .dwg drops to HTML5 onDrop
    expect(tauriConf.app.windows[0]?.dragDropEnabled).toBe(false);

    // NSIS installer must wire custom hooks that ask the user about .DWG/.DXF association instead of silently skipping/forcing
    expect(tauriConf.bundle.windows.nsis.installerHooks).toBe('./nsis/installer-hooks.nsh');
    expect(installerHooksText).toContain('NSIS_HOOK_POSTINSTALL');
    expect(installerHooksText).toContain('NSIS_HOOK_PREUNINSTALL');
    expect(installerHooksText).toContain('MessageBox MB_YESNO');
    expect(installerHooksText).toContain('Desk2D.dwg');

    // .dwg should not be unconditionally hijacked via bundle.fileAssociations without asking
    const staticExts = tauriConf.bundle.fileAssociations.flatMap((a) => a.ext);
    expect(staticExts).not.toContain('dwg');
    expect(staticExts).toContain('f2d');
  });

  it('persists, deduplicates, caps, and clears recently inserted symbol IDs', () => {
    const store = makeMemoryStorage();
    expect(readRecentSymbolIds(null)).toEqual([]);
    expect(readRecentSymbolIds(store)).toEqual([]);

    store.setItem(RECENT_SYMBOLS_STORAGE_KEY, '{not-json');
    expect(readRecentSymbolIds(store)).toEqual([]);

    expect(recordRecentSymbolIds(['DOOR-SINGLE-90', 'WC-TOILET'], store)).toEqual([
      'DOOR-SINGLE-90',
      'WC-TOILET',
    ]);
    // Re-inserting an existing symbol promotes it to the front without duplicating
    expect(recordRecentSymbolIds(['WC-TOILET', 'HEX-BOLT-M12'], store)).toEqual([
      'WC-TOILET',
      'HEX-BOLT-M12',
      'DOOR-SINGLE-90',
    ]);
    expect(readRecentSymbolIds(store)).toEqual(['WC-TOILET', 'HEX-BOLT-M12', 'DOOR-SINGLE-90']);

    // Enforce MAX_RECENT_SYMBOLS cap
    const many = Array.from({ length: MAX_RECENT_SYMBOLS + 8 }, (_, i) => `SYM-${i}`);
    const capped = recordRecentSymbolIds(many, store);
    expect(capped).toHaveLength(MAX_RECENT_SYMBOLS);
    expect(capped[0]).toBe('SYM-0');

    expect(clearRecentSymbolIds(store)).toEqual([]);
    expect(readRecentSymbolIds(store)).toEqual([]);
  });

  it('defaults command learning hints to enabled and persists opt-out cleanly', () => {
    const store = makeMemoryStorage();
    expect(readCommandLearningHints(null)).toBe(true);
    expect(readCommandLearningHints(store)).toBe(true);

    expect(writeCommandLearningHints(false, store)).toBe(false);
    expect(store.getItem(COMMAND_LEARNING_HINTS_STORAGE_KEY)).toBe('0');
    expect(readCommandLearningHints(store)).toBe(false);

    expect(writeCommandLearningHints(true, store)).toBe(true);
    expect(store.getItem(COMMAND_LEARNING_HINTS_STORAGE_KEY)).toBe('1');
    expect(readCommandLearningHints(store)).toBe(true);
  });

  it('persists, normalizes, and guards hidden top-menu ribbon tabs cleanly', () => {
    const store = makeMemoryStorage();
    expect(readHiddenRibbonTabs(null)).toEqual([]);
    expect(readHiddenRibbonTabs(store)).toEqual([]);

    store.setItem(HIDDEN_RIBBON_TABS_STORAGE_KEY, '{corrupt-json');
    expect(readHiddenRibbonTabs(store)).toEqual([]);

    // Normalizes order, deduplicates, ignores invalid IDs
    expect(normalizeHiddenRibbonTabs(['output', 'INSERT', 'bogus', 'insert', 'view'])).toEqual([
      'insert',
      'view',
      'output',
    ]);

    // Refuses to hide every single tab in RIBBON_TAB_ORDER (keeps 'home' visible)
    expect(
      normalizeHiddenRibbonTabs(['home', 'insert', 'annotate', 'parametric', 'view', 'tools', 'poweredit', 'output']),
    ).not.toContain('home');

    const saved = writeHiddenRibbonTabs(['output', 'annotate', 'insert'], store);
    expect(saved).toEqual(['insert', 'annotate', 'output']);
    expect(readHiddenRibbonTabs(store)).toEqual(['insert', 'annotate', 'output']);

    // Toggling visibility refuses to hide the last remaining visible tab in availableTabs
    const coreTabs = ['home', 'insert', 'annotate', 'view', 'tools', 'output'] as const;
    let hidden = setRibbonTabVisibility([], 'insert', false, coreTabs);
    hidden = setRibbonTabVisibility(hidden, 'annotate', false, coreTabs);
    hidden = setRibbonTabVisibility(hidden, 'view', false, coreTabs);
    hidden = setRibbonTabVisibility(hidden, 'tools', false, coreTabs);
    hidden = setRibbonTabVisibility(hidden, 'output', false, coreTabs);
    expect(hidden).toEqual(['insert', 'annotate', 'view', 'tools', 'output']);
    // Attempting to hide 'home' (last remaining visible tab) is a no-op
    expect(setRibbonTabVisibility(hidden, 'home', false, coreTabs)).toEqual(hidden);
    // Turning 'insert' back on works immediately
    expect(setRibbonTabVisibility(hidden, 'insert', true, coreTabs)).toEqual(['annotate', 'view', 'tools', 'output']);
  });
});

it('only enables flattening future DXF/DWG imports by explicit choice', () => {
  const store = makeMemoryStorage();
  expect(readPure2DImports(store)).toBe(false);
  writePure2DImports(true, store);
  expect(readPure2DImports(store)).toBe(true);
  writePure2DImports(false, store);
  expect(readPure2DImports(store)).toBe(false);
  expect(readPure2DImports(null)).toBe(false);
});
