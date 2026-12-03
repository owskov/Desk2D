import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  DEFAULT_APP_PROMPT_SUPPRESSED_KEY,
  DEFAULT_DRAWING_FORMAT_FALLBACK,
  DEFAULT_DRAWING_FORMAT_STORAGE_KEY,
  FileAssociationStatusResponse,
  formatDrawingFileName,
  normalizeDefaultDrawingFormat,
  normalizeFileAssociationStatus,
  PreferenceStorageLike,
  readDefaultDrawingFormat,
  readSuppressDefaultAppPrompt,
  resolveCommandName,
  resolveDrawingFileFormat,
  shouldPromptForDefaultApps,
  writeDefaultDrawingFormat,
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
  it('defaults to dwg when storage is empty, missing, or invalid', () => {
    const store = makeMemoryStorage();
    expect(DEFAULT_DRAWING_FORMAT_FALLBACK).toBe('dwg');
    expect(readDefaultDrawingFormat(null)).toBe('dwg');
    expect(readDefaultDrawingFormat(store)).toBe('dwg');

    store.setItem(DEFAULT_DRAWING_FORMAT_STORAGE_KEY, 'pdf');
    expect(readDefaultDrawingFormat(store)).toBe('dwg');

    const throwingStore: PreferenceStorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(readDefaultDrawingFormat(throwingStore)).toBe('dwg');
    expect(writeDefaultDrawingFormat('dxf', throwingStore)).toBe('dxf');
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
    expect(normalizeDefaultDrawingFormat(undefined)).toBe('dwg');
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
  });
});
