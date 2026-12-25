import { beforeAll, describe, expect, it } from 'vitest';
import {
  detachOwnAutosaveForRecovery,
  instanceAutosaveKey,
  listRecoverableAutosaves,
  readAutosaveIndex,
  rewriteRecoverySlot,
  writeInstanceAutosave,
  type StorageLike,
} from './instanceAutosave';
import { bundleWithout, drawingsOfRaw, labelFor, recoveryRows, recoverySlotVersion, restoredDrawingNames } from './recoveryDrawings';
import { appHistoryLine } from './appHistoryText';
import { loadAppLanguage, trUi, SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS } from './i18n';

class MemStore implements StorageLike {
  data = new Map<string, string>();
  quotaChars = Infinity;
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) {
    let used = v.length;
    for (const [key, val] of this.data) if (key !== k) used += val.length;
    if (used > this.quotaChars) throw new DOMException('full', 'QuotaExceededError');
    this.data.set(k, v);
  }
  removeItem(k: string) { this.data.delete(k); }
}

const one = (name: string, n: number, file?: string) => JSON.stringify({
  format: 'Free2dCad', schemaVersion: 4, ...(file ? { sourceFileName: file } : {}),
  document: { name, entities: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'line' })), layers: [] },
});
const bundle = (...docs: string[]) => JSON.stringify({ format: 'Free2dCadAutosaveMultiTab', schemaVersion: 1, docs });

describe('gendan-besked-01 recovery list', () => {
  beforeAll(async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) await loadAppLanguage(lang);
  });

  it('lists every drawing with name and objects, newest copy first, from the stored drawing list', () => {
    const store = new MemStore();
    writeInstanceAutosave('inst_a', { name: 'A (+1)', drawings: [{ name: 'A', objects: 3 }, { name: 'B', fileName: 'B.dxf', objects: 5 }] },
      bundle(one('A', 3), one('B', 5, 'B.dxf')), store, 1000);
    writeInstanceAutosave('inst_b', { name: 'C', drawings: [{ name: 'C', objects: 7 }] }, one('C', 7), store, 2000);
    // Both windows closed: no longer live.
    store.removeItem('free2dcad_autosave_live_v3');
    const rows = recoveryRows(listRecoverableAutosaves('inst_new', store, 3000));
    expect(rows.map((r) => [r.name, r.objects])).toEqual([['C', 7], ['A', 3], ['B.dxf', 5]]);
    expect(rows.every((r) => !r.damaged)).toBe(true);
  });

  it('reads names and counts from the copy when it was stored without a list, and marks an unreadable copy damaged', () => {
    const rows = recoveryRows([
      { id: 'old', name: 'Old', updatedAt: 5, raw: bundle(one('X', 2), '{"broken') },
      { id: 'bad', name: 'Broken', updatedAt: 9, raw: '{"format":"Free2dCad","document":{"entities":[{' },
    ]);
    expect(rows.map((r) => [r.name, r.objects, r.damaged])).toEqual([['Broken', null, true], ['X', 2, false], ['Old', null, true]]);
    expect(drawingsOfRaw('not json')).toBeNull();
  });

  it('keeps the drawing list when a crashed window copy is detached at boot (F5 never loses it)', () => {
    const store = new MemStore();
    writeInstanceAutosave('inst_a', { name: 'A', drawings: [{ name: 'A', objects: 4 }] }, one('A', 4), store, 1000);
    const rec = detachOwnAutosaveForRecovery('inst_a', store, 1500);
    expect(rec).toMatch(/^rec_/);
    expect(readAutosaveIndex(store).find((e) => e.id === rec)?.drawings).toEqual([{ name: 'A', objects: 4 }]);
    // Drawing on in the same window writes its own slot; the detached copy stays.
    writeInstanceAutosave('inst_a', { name: 'New', drawings: [{ name: 'New', objects: 1 }] }, one('New', 1), store, 2000);
    expect(store.getItem(instanceAutosaveKey(rec!))).toBe(one('A', 4));
  });

  it('removes restored or discarded drawings from a bundle and keeps the rest recoverable with its time', () => {
    const raw = bundle(one('A', 1), one('B', 2), one('C', 3));
    expect(drawingsOfRaw(bundleWithout(raw, new Set([1]))!)!.map((d) => d!.name)).toEqual(['A', 'C']);
    expect(bundleWithout(raw, new Set([0, 1]))).toBe(one('C', 3));
    expect(bundleWithout(raw, new Set([0, 1, 2]))).toBeNull();
    expect(bundleWithout(one('A', 1), new Set([0]))).toBeNull();
    const store = new MemStore();
    expect(rewriteRecoverySlot('rec_x', labelFor([{ name: 'C', objects: 3 }]), one('C', 3), 777, store)).toBe(true);
    const listed = listRecoverableAutosaves('inst_new', store, 1000);
    expect(listed.map((l) => [l.id, l.updatedAt, l.drawings?.[0].objects])).toEqual([['rec_x', 777, 3]]);
    // Never marks the slot live.
    expect(store.getItem('free2dcad_autosave_live_v3')).toBeNull();
  });

  it('a copy that lost one drawing counts as changed, so the list never shows the removed line again (User Test R1)', () => {
    const store = new MemStore();
    const raw = bundle(one('A', 1), one('B', 2));
    rewriteRecoverySlot('rec_x', labelFor([{ name: 'A', objects: 1 }, { name: 'B', objects: 2 }]), raw, 500, store);
    const before = listRecoverableAutosaves('inst_new', store, 1000)[0];
    rewriteRecoverySlot('rec_x', labelFor([{ name: 'B', objects: 2 }]), bundleWithout(raw, new Set([0]))!, 500, store);
    const after = listRecoverableAutosaves('inst_new', store, 1000)[0];
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(recoverySlotVersion(after)).not.toBe(recoverySlotVersion(before));
    const rowsBefore = recoveryRows([before]);
    const rowsAfter = recoveryRows([after]);
    expect(rowsAfter.map((r) => r.name)).toEqual(['B']);
    // The old line's key never matches the new line, so hiding one never hides the other.
    expect(rowsBefore.map((r) => r.key)).not.toContain(rowsAfter[0].key);
  });

  it('a full store keeps the copy as it was', () => {
    const store = new MemStore();
    rewriteRecoverySlot('rec_x', 'X', one('X', 2), 10, store);
    store.quotaChars = 10;
    expect(rewriteRecoverySlot('rec_x', 'X', one('X', 9), 10, store)).toBe(false);
    expect(store.getItem(instanceAutosaveKey('rec_x'))).toBe(one('X', 2));
  });

  it('gives a restored Drawing1 a free name instead of a second Drawing1 tab; named files keep their name', () => {
    expect(restoredDrawingNames(['Drawing1.f2d'], [{ docName: 'Drawing1', fileName: 'Drawing1.f2d' }, { docName: 'Drawing1' }], 'en'))
      .toEqual(['Drawing2', 'Drawing3']);
    expect(restoredDrawingNames([], [{ docName: 'Drawing1' }], 'en')).toEqual([null]);
    expect(restoredDrawingNames(['Plan.dxf'], [{ docName: 'Plan', fileName: 'Plan.dxf' }], 'en')).toEqual([null]);
  });

  it('every recovery text exists in all 13 languages and the history lines are translated (no English in Swedish)', () => {
    const keys = Object.keys(UI_TRANSLATIONS.en).filter((k) => k.startsWith('recovery::'));
    expect(keys.length).toBeGreaterThanOrEqual(20);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const k of keys) expect(UI_TRANSLATIONS[lang]?.[k], `${lang} ${k}`).toBeTruthy();
    }
    expect(trUi('Restore all ({count})', 'sv', 'recovery')).toBe('Återställ alla ({count})');
    const lines = [
      'Restored autosaved drawing "Ritning1" (2 objects).',
      'Restored autosaved drawing "Ritning1" (1 object).',
      'Restored 2 autosaved drawings ("A", "B").',
      '1 more unsaved drawing is waiting: open the list with the button in the tab bar.',
      '3 more unsaved drawings are waiting: open the list with the button in the tab bar.',
      'Skipped 2 damaged drawings inside the recovery copy.',
      'Restore Autosave: "X" is damaged and cannot be opened; it was kept.',
      'Restore Autosave: discarded the unsaved drawing "X".',
      'Storage is full: the recovery copy is kept until you save the restored drawings (Ctrl+S).',
    ];
    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en')) {
      for (const line of lines) {
        const shown = appHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).toBeTruthy();
        expect(shown).not.toBe(line);
      }
    }
    expect(appHistoryLine(lines[0], 'sv')).toBe('Återställde autosparad ritning "Ritning1" (2 objekt).');
  });
});
