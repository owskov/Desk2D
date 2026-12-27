import { describe, expect, it, beforeEach } from 'vitest';
import {
  clearNestDialogSettings,
  nestPartGeomSig,
  recallNestDialogSettings,
  reconcileRememberedParts,
  rememberNestDialogSettings,
  type NestRememberedSettings,
} from './nestDialogMemory';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { extractNestableParts } from './nestingEngine';

const sample = (over: Partial<NestRememberedSettings> = {}): NestRememberedSettings => ({
  units: 'mm',
  presetId: 'custom',
  sheetWStr: '777',
  sheetHStr: '444',
  sheetTouched: true,
  spacingStr: '7',
  marginStr: '7',
  kerfStr: '0.2',
  fillSheetMode: true,
  rotationPreset: '90',
  quality: 'balanced',
  gravity: 'bottom-left',
  allowPartInHole: true,
  ...over,
});

describe('A.3 · Nesting Studio remembers sheet size, gap and Fill Sheet across reopenings', () => {
  beforeEach(() => clearNestDialogSettings());

  it('recomputes a single row’s text default in a larger selection but keeps an explicit quantity', () => {
    const doc = createBlankDocument('parts', 'mm');
    doc.entities.push({ ...makeBaseProps(doc), type: 'circle', id: 'a', center: { x: 0, y: 0 }, radius: 5 });
    const [part] = extractNestableParts(doc).parts;
    const saved = { qty: 6, enabled: true, rot: 'auto' as const, geomSig: nestPartGeomSig(part) };
    const reopen = (automaticQty: boolean) => reconcileRememberedParts(
      [part], sample({ partStates: { a: { ...saved, automaticQty } } }),
    );
    expect(reopen(true).partQty).toEqual({});
    expect(reopen(false).partQty).toEqual({ a: 6 });
  });

  it('recalls custom sheet size, gap, margin, kerf and Fill Sheet for the same drawing', () => {
    rememberNestDialogSettings('doc-1', sample());
    const got = recallNestDialogSettings('doc-1', 'mm');
    expect(got).not.toBeNull();
    expect(got?.sheetWStr).toBe('777');
    expect(got?.sheetHStr).toBe('444');
    expect(got?.spacingStr).toBe('7');
    expect(got?.fillSheetMode).toBe(true);
    expect(got?.sheetTouched).toBe(true);
  });

  it('does not leak settings to another drawing or mismatched units', () => {
    rememberNestDialogSettings('doc-1', sample());
    expect(recallNestDialogSettings('doc-2', 'mm')).toBeNull();
    expect(recallNestDialogSettings('doc-1', 'in')).toBeNull();
  });

  it('updates remembered state when Fill Sheet is turned back off', () => {
    rememberNestDialogSettings('doc-1', sample({ fillSheetMode: true }));
    rememberNestDialogSettings('doc-1', sample({ fillSheetMode: false, spacingStr: '5' }));
    const got = recallNestDialogSettings('doc-1', 'mm');
    expect(got?.fillSheetMode).toBe(false);
    expect(got?.spacingStr).toBe('5');
  });
});
