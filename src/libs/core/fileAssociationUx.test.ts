import { describe, expect, it } from 'vitest';
import manifestTemplate from '../../../src-tauri/msix/AppxManifest.xml.template?raw';
import wixAssocFragment from '../../../src-tauri/wix/cad-file-associations.wxs?raw';
import tauriConf from '../../../src-tauri/tauri.conf.json';
import {
  describeFileAssociationItem,
  describeFileAssociationOutcome,
  FileAssociationItem,
  friendlyFileHandlerName,
  normalizeFileAssociationStatus,
  leftDesk2DTypes,
  newlyDesk2DTypes,
  readFileAssocSelection,
  selectionKeyWith,
  settingsFileAssocView,
  shouldPromptForDefaultApps,
  writeFileAssocSelection,
} from './appPreferences';

function item(partial: Partial<FileAssociationItem> & { ext: FileAssociationItem['ext'] }): FileAssociationItem {
  return {
    progId: `Desk2D.${partial.ext.slice(1)}`,
    label: partial.ext,
    description: partial.ext,
    registered: true,
    isDefault: false,
    currentHandler: '',
    userChoiceLocked: false,
    available: true,
    ...partial,
  };
}

describe('Windows default-app UX (D2D-20261211-569F8A)', () => {
  it('distinguishes a matching display name from a verified Desk2D association', () => {
    const other = item({ ext: '.dxf', currentHandlerName: 'Desk2D', currentHandler: 'Other.dxf' });
    expect(describeFileAssociationItem(other, true)).toMatchObject({
      tone: 'warn', text: 'Desk2D · ikke bekræftet', title: expect.stringContaining('Standardapps'),
    });
    expect(describeFileAssociationItem(other).text).toContain('unconfirmed');
    expect(describeFileAssociationItem({ ...other, isDefault: true }, true).tone).toBe('ok');
  });

  it('normalizes Store/MSIX status fields and defaults items to available', () => {
    const st = normalizeFileAssociationStatus({
      supported: true,
      installKind: 'msix',
      settingsOnly: true,
      unavailableExtensions: ['.dxf', 7],
      items: [
        { ext: '.dwg', isDefault: false, currentHandler: 'dwgviewr.9128.409', currentHandlerName: 'dwgviewr' },
        { ext: '.dxf', available: false },
        { ext: '.f2d', isDefault: true },
      ],
    });
    expect(st.installKind).toBe('msix');
    expect(st.settingsOnly).toBe(true);
    expect(st.unavailableExtensions).toEqual(['.dxf']);
    expect(st.items.map((i) => i.available)).toEqual([true, false, true]);
    expect(st.items[0].currentHandlerName).toBe('dwgviewr');
    // Legacy launcher payloads without the new fields stay "available" and not settings-only.
    const legacy = normalizeFileAssociationStatus({ supported: true, items: [{ ext: '.dwg' }] });
    expect(legacy.settingsOnly).toBeUndefined();
    expect(legacy.items[0].available).toBe(true);
  });

  it('shows readable program names instead of raw ProgIDs', () => {
    expect(friendlyFileHandlerName({ currentHandler: 'dwgviewr.9128.409' })).toBe('DWG TrueView');
    expect(friendlyFileHandlerName({ currentHandler: 'x', currentHandlerName: 'dwgviewr' })).toBe('DWG TrueView');
    expect(friendlyFileHandlerName({ currentHandler: 'AppXk2v8mq0ps7d1x2c3' })).toBe('a Microsoft Store app');
    expect(friendlyFileHandlerName({ currentHandler: 'SomeCad.Drawing' })).toBe('SomeCad.Drawing');
    expect(friendlyFileHandlerName({ currentHandler: '' })).toBe('');
  });

  it('badges say where the file opens today, never "Windows confirm (…)"', () => {
    expect(describeFileAssociationItem(item({ ext: '.f2d', isDefault: true }))).toMatchObject({
      tone: 'ok',
      text: '✓ Opens in Desk2D',
    });
    const other = describeFileAssociationItem(
      item({ ext: '.dxf', currentHandler: 'dwgviewr.9128.409', userChoiceLocked: true }),
    );
    expect(other).toMatchObject({ tone: 'warn', text: 'Opens in DWG TrueView' });
    expect(other.text).not.toMatch(/confirm/i);
    const unavailable = describeFileAssociationItem(item({ ext: '.dwg', available: false }));
    expect(unavailable.tone).toBe('muted');
    expect(unavailable.title).toMatch(/next Microsoft Store update/);
    expect(unavailable.title).toMatch(/File → Open/);
    expect(describeFileAssociationItem(item({ ext: '.dwt' })).text).toBe('No default app');
  });

  it('outcome message tells exactly what to click next (classic installer, Windows confirmation needed)', () => {
    const st = normalizeFileAssociationStatus({
      supported: true,
      openedWindowsSettings: true,
      items: [
        { ext: '.dwg', isDefault: false, userChoiceLocked: true },
        { ext: '.dxf', isDefault: false, userChoiceLocked: true },
        { ext: '.f2d', isDefault: true },
      ],
    });
    const msg = describeFileAssociationOutcome(st, ['.dwg', '.dxf', '.f2d']);
    expect(msg).toMatch(/registered for \.dwg, \.dxf/);
    expect(msg).toMatch(/Windows Settings window that just opened/);
    expect(msg).toMatch(/choose Desk2D, then click "Set default"/);
    expect(msg).toMatch(/updates automatically/);
  });

  it('outcome message for Store builds explains unavailable types with a remediation', () => {
    const st = normalizeFileAssociationStatus({
      supported: true,
      settingsOnly: true,
      openedWindowsSettings: false,
      unavailableExtensions: ['.dwg', '.dxf'],
      items: [
        { ext: '.dwg', available: false },
        { ext: '.dxf', available: false },
        { ext: '.f2d', isDefault: false },
        { ext: '.dwt', isDefault: true },
      ],
    });
    const msg = describeFileAssociationOutcome(st, ['.dwg', '.dxf', '.f2d', '.dwt']);
    expect(msg).toMatch(/Click "Open Windows Settings", then: click \.f2d/);
    expect(msg).not.toMatch(/registered for/);
    expect(msg).toMatch(/\.dwg, \.dxf: this Microsoft Store version/);
    expect(msg).toMatch(/File → Open/);
  });

  it('outcome message confirms success and handles an empty selection', () => {
    const ok = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: true },
        { ext: '.dxf', isDefault: true },
      ],
    });
    expect(describeFileAssociationOutcome(ok, ['.dwg', '.dxf'])).toBe('Done — .dwg, .dxf open in Desk2D.');
    const released = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: false, currentHandler: 'dwgviewr.9128.409' },
        { ext: '.dxf', isDefault: false },
      ],
    });
    expect(describeFileAssociationOutcome(released, [])).toMatch(/No file types selected/);
  });

  it('never claims an unticked type went back while Windows still opens it in Desk2D (council R2)', () => {
    // .dxf was confirmed in Windows Settings (UserChoice): unticking + apply cannot hand it back.
    const st = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: true },
        { ext: '.dxf', isDefault: true },
      ],
    });
    const msg = describeFileAssociationOutcome(st, ['.dwg']);
    expect(msg).toMatch(/Windows still opens \.dxf in Desk2D \(chosen in Windows Settings, or set for all users by the installer\)/);
    expect(msg).toMatch(/type \.dxf under "Set a default for a file type"/);
    const all = describeFileAssociationOutcome(st, []);
    expect(all).not.toMatch(/went back to their previous program/);
    expect(all).toMatch(/Windows still opens \.dwg, \.dxf in Desk2D/);
  });

  it('names types that were handed back to their previous program (user-test R4)', () => {
    const before = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: true },
        { ext: '.dwt', isDefault: true },
        { ext: '.dxf', isDefault: true },
      ],
    });
    const after = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: true },
        { ext: '.dwt', isDefault: false, currentHandler: '' },
        { ext: '.dxf', isDefault: false, currentHandler: 'dwgviewr.9128.409' },
      ],
    });
    const msg = describeFileAssociationOutcome(after, ['.dwg'], before);
    expect(msg).toMatch(/Done — \.dwg opens in Desk2D\./);
    expect(msg).toMatch(/\.dwt no longer opens in Desk2D \(no default app now\)\./);
    expect(msg).toMatch(/\.dxf opens in DWG TrueView again\./);
    // Without the previous status nothing is claimed.
    expect(describeFileAssociationOutcome(after, ['.dwg'])).not.toMatch(/again|no longer/);
  });

  it('clearing every type reports each hand-back honestly, including "no default app" (council R5)', () => {
    const before = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: true },
        { ext: '.dwt', isDefault: true },
      ],
    });
    const after = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: false, currentHandler: 'dwgviewr.9128.409' },
        { ext: '.dwt', isDefault: false, currentHandler: '' },
      ],
    });
    const msg = describeFileAssociationOutcome(after, [], before);
    expect(msg).toMatch(/^No file types selected — Desk2D no longer sets itself as the default for CAD files\./);
    expect(msg).toMatch(/\.dwg opens in DWG TrueView again\./);
    expect(msg).toMatch(/\.dwt no longer opens in Desk2D \(no default app now\)\./);
    expect(msg).not.toMatch(/went back to their previous program|no longer offered/);
  });

  it('asks to confirm several types one at a time (user-test R8)', () => {
    const st = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: false, userChoiceLocked: true, currentHandler: 'dwgviewr' },
        { ext: '.dxf', isDefault: false, userChoiceLocked: true, currentHandler: 'dwgviewr' },
      ],
      lockedExtensions: ['.dwg', '.dxf'],
      openedWindowsSettings: true,
    });
    const msg = describeFileAssociationOutcome(st, ['.dwg', '.dxf']);
    expect(msg).toMatch(/for \.dwg and \.dxf one at a time, click the type, choose Desk2D, then click "Set default"\./);
  });

  it('groups hand-backs per program in one sentence (user-test R7)', () => {
    const before = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: true },
        { ext: '.f2d', isDefault: true },
        { ext: '.dwt', isDefault: true },
      ],
    });
    const after = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: true },
        { ext: '.f2d', isDefault: false, currentHandler: '' },
        { ext: '.dwt', isDefault: false, currentHandler: '' },
      ],
    });
    const msg = describeFileAssociationOutcome(after, ['.dwg'], before);
    expect(msg).toMatch(/\.f2d and \.dwt no longer open in Desk2D \(no default app now\)\./);
    expect(msg.match(/no default app now/g)).toHaveLength(1);
  });

  it('remembers the applied selection and does not nag for types left out on purpose (user-test R4)', () => {
    const mem = new Map<string, string>();
    const store = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    };
    expect(readFileAssocSelection(store)).toBeNull();
    writeFileAssocSelection(['.dwg', '.dxf', '.bogus', '.dwg'], store);
    expect(readFileAssocSelection(store)).toEqual(['.dwg', '.dxf']);
    const st = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', isDefault: true },
        { ext: '.dxf', isDefault: true },
        { ext: '.dwt', isDefault: false },
      ],
    });
    expect(shouldPromptForDefaultApps(st, false, readFileAssocSelection(store))).toBe(false);
    expect(shouldPromptForDefaultApps(st, false, null)).toBe(true);
    mem.set('desk2d_file_assoc_selection_v1', '{not json');
    expect(readFileAssocSelection(store)).toBeNull();
  });

  it('Store startup prompt only nags when another program owns a type (council R2)', () => {
    const onlyDesk2D = normalizeFileAssociationStatus({
      supported: true,
      settingsOnly: true,
      items: [
        { ext: '.f2d', isDefault: false, currentHandler: '' },
        { ext: '.dwt', isDefault: false, currentHandler: '' },
      ],
    });
    expect(shouldPromptForDefaultApps(onlyDesk2D, false)).toBe(false);
    const other = normalizeFileAssociationStatus({
      supported: true,
      settingsOnly: true,
      items: [
        { ext: '.dwg', isDefault: false, currentHandler: 'dwgviewr.9128.409' },
        { ext: '.f2d', isDefault: false, currentHandler: '' },
      ],
    });
    expect(shouldPromptForDefaultApps(other, false)).toBe(true);
    // Classic installs keep prompting for a type with no handler (registration still needed).
    const classic = normalizeFileAssociationStatus({ supported: true, items: [{ ext: '.f2d', isDefault: false }] });
    expect(shouldPromptForDefaultApps(classic, false)).toBe(true);
  });

  it('startup prompt ignores types the install cannot offer', () => {
    const st = normalizeFileAssociationStatus({
      supported: true,
      items: [
        { ext: '.dwg', available: false },
        { ext: '.f2d', isDefault: true },
      ],
    });
    expect(shouldPromptForDefaultApps(st, false)).toBe(false);
  });

  it('every install type declares .dwg/.dxf so Windows can list Desk2D (MSIX manifest + MSI fragment)', () => {
    for (const ext of ['.dwg', '.dxf', '.f2d', '.dwt']) {
      expect(manifestTemplate).toContain(`>${ext}</uap:FileType>`);
    }
    for (const ext of ['dwg', 'dxf']) {
      expect(wixAssocFragment).toContain(`Key="Software\\Classes\\.${ext}\\OpenWithProgids" Name="Desk2D.${ext}"`);
      expect(wixAssocFragment).toContain(`Key="Software\\Classes\\Desk2D.${ext}\\shell\\open\\command"`);
    }
    expect(wixAssocFragment).toContain('Key="Software\\RegisteredApplications" Name="Desk2D"');
    // The MSI must never take over the user's current .dwg/.dxf default.
    expect(wixAssocFragment).not.toMatch(/Key="Software\\Classes\\\.(dwg|dxf)"(?![^>]*OpenWithProgids)/);
    const wix = (tauriConf as { bundle: { windows: { wix: { fragmentPaths: string[]; componentGroupRefs: string[] } } } })
      .bundle.windows.wix;
    expect(wix.fragmentPaths).toContain('./wix/cad-file-associations.wxs');
    expect(wix.componentGroupRefs).toContain('Desk2DCadFileAssociations');
    expect(wixAssocFragment).toContain('<ComponentGroup Id="Desk2DCadFileAssociations">');
  });
});

describe('Settings file-association view state (council R7)', () => {
  const st = (settingsOnly: boolean, items: FileAssociationItem[]) => ({ supported: true, settingsOnly, items });

  it('Store: a type still opening elsewhere keeps Settings from claiming "all set"', () => {
    const status = st(true, [
      item({ ext: '.dwg', currentHandler: 'dwgviewr' }),
      item({ ext: '.dxf', currentHandler: 'dwgviewr' }),
      item({ ext: '.f2d', isDefault: true }),
    ]);
    // Seed holds only the type already in Desk2D; Store users cannot tick, so every offerable type is wanted.
    const v = settingsFileAssocView(status, new Set(['.f2d']), null, '.f2d');
    expect(v.pendingExts).toEqual(['.dwg', '.dxf']);
    expect(v.allSet).toBe(false);
    expect(v.hasChanges).toBe(false);
  });

  it('Store: all set once every offerable type opens in Desk2D (unavailable types ignored)', () => {
    const status = st(true, [
      item({ ext: '.dwg', isDefault: true }),
      item({ ext: '.dxf', available: false }),
      item({ ext: '.f2d', isDefault: true }),
    ]);
    const v = settingsFileAssocView(status, new Set(['.dwg', '.f2d']), null, '.dwg,.f2d');
    expect(v.allSet).toBe(true);
    expect(v.desk2DExts).toEqual(['.dwg', '.f2d']);
  });

  it('classic: nothing ticked and nothing in Desk2D is not "all set" (guidance stays visible)', () => {
    const status = st(false, [item({ ext: '.dwg' }), item({ ext: '.dxf' })]);
    const v = settingsFileAssocView(status, new Set(), null, '');
    expect(v.allSet).toBe(false);
    expect(v.hasChanges).toBe(false);
  });

  it('classic: dropping a saved type Windows never confirmed can be applied', () => {
    const status = st(false, [item({ ext: '.dwg', isDefault: true }), item({ ext: '.dxf', currentHandler: 'dwgviewr' })]);
    const started = settingsFileAssocView(status, new Set(['.dwg', '.dxf']), null, '.dwg,.dxf');
    expect(started.hasChanges).toBe(true); // .dxf still to confirm
    expect(started.applyLabel).toBe('Set as default');
    const dropped = settingsFileAssocView(status, new Set(['.dwg']), null, '.dwg,.dxf');
    expect(dropped.hasChanges).toBe(true);
    expect(dropped.applyLabel).toBe('Apply changes');
    const cleared = settingsFileAssocView(st(false, [item({ ext: '.dxf' })]), new Set(), null, '.dxf');
    expect(cleared.hasChanges).toBe(true);
    // After applying, the applied selection is the new baseline: nothing left to do.
    const after = settingsFileAssocView(status, new Set(['.dwg']), '.dwg', '.dwg');
    expect(after.hasChanges).toBe(false);
    expect(after.allSet).toBe(true);
  });

  it('a type chosen in Windows after edits joins ticks and baseline, so Settings reaches "all set" (council R8)', () => {
    const before = new Set(['.dwg']);
    const status = st(false, [item({ ext: '.dwg', isDefault: true }), item({ ext: '.dxf', isDefault: true })]);
    const newly = newlyDesk2DTypes(before, status.items);
    expect(newly).toEqual(['.dxf']);
    expect(newlyDesk2DTypes(null, status.items)).toEqual([]);
    const baseline = selectionKeyWith('.dwg', newly);
    expect(baseline).toBe('.dwg,.dxf');
    const v = settingsFileAssocView(status, new Set(['.dwg', ...newly]), '.dwg', baseline);
    expect(v.hasChanges).toBe(false);
    expect(v.allSet).toBe(true);
    expect(selectionKeyWith('', ['.f2d'])).toBe('.f2d');
  });

  it('detects a kept type that the user moved away from Desk2D in Windows (user-test R10)', () => {
    const status = st(false, [
      item({ ext: '.dwg', currentHandler: 'dwgviewr' }),
      item({ ext: '.dxf', isDefault: true }),
      item({ ext: '.dwt', available: false }),
    ]);
    expect(leftDesk2DTypes(new Set(['.dwg', '.dxf', '.dwt']), status.items)).toEqual(['.dwg', '.dwt']);
    expect(leftDesk2DTypes(null, status.items)).toEqual([]);
  });

  it('classic: a hand-back Windows kept is reported as kept, not re-applicable', () => {
    const status = st(false, [item({ ext: '.dwg', isDefault: true }), item({ ext: '.dxf', isDefault: true })]);
    const v = settingsFileAssocView(status, new Set(['.dwg']), '.dwg', '.dwg');
    expect(v.onlyStuckReleases).toBe(true);
    expect(v.keptAfterApply).toEqual(['.dxf']);
    expect(v.allSet).toBe(false);
  });
});
