import { describe, expect, it } from 'vitest';
import {
  addCustomSpellWord,
  createBlankDocument,
  FEATURE_REGISTRY,
  getFeatureForCommand,
  isFeatureEnabled,
  loadCustomSpellDictionary,
  makeBaseProps,
  removeCustomSpellWord,
  spellCheckDocument,
} from '@core/index';
import { isToolPanelId } from '../components/ToolDock';

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('Wave 1C UX — Spell workshop dictionary, modeless Styles/Spell & annotation_styles_qa split', () => {
  it('suggests MOUNTING for MOUNTNG, DIMENSIONS for DIMENSONS, and EDGES for EGDES', () => {
    const doc = createBlankDocument();
    doc.entities.push(
      { ...makeBaseProps(doc), type: 'text', position: { x: 0, y: 0 }, text: '4X M8 MOUNTNG HOLES', height: 5, rotation: 0, align: 'left' },
      { ...makeBaseProps(doc), type: 'text', position: { x: 0, y: 10 }, text: 'ALL DIMENSONS IN MM', height: 5, rotation: 0, align: 'left' },
      { ...makeBaseProps(doc), type: 'text', position: { x: 0, y: 20 }, text: 'DEBURR ALL EGDES', height: 5, rotation: 0, align: 'left' },
    );

    const issues = spellCheckDocument(doc);
    const byWord = new Map(issues.map((i) => [i.word, i.suggestions]));
    expect(byWord.get('MOUNTNG')).toContain('MOUNTING');
    expect(byWord.get('DIMENSONS')).toContain('DIMENSIONS');
    expect(byWord.get('EGDES')).toContain('EDGES');
  });

  it('persists custom spell dictionary words and suppresses them in spellCheckDocument', () => {
    const store = makeMemoryStorage();
    expect(loadCustomSpellDictionary(store)).toEqual([]);

    const added = addCustomSpellWord('XZFLANGEBLK', store);
    expect(added).toEqual(['xzflangeblk']);
    expect(loadCustomSpellDictionary(store)).toEqual(['xzflangeblk']);

    const doc = createBlankDocument();
    doc.entities.push({
      ...makeBaseProps(doc),
      type: 'text',
      position: { x: 0, y: 0 },
      text: 'PART XZFLANGEBLK REV A',
      height: 5,
      rotation: 0,
      align: 'left',
    });
    expect(spellCheckDocument(doc).some((i) => i.word === 'XZFLANGEBLK')).toBe(true);
    expect(spellCheckDocument(doc, loadCustomSpellDictionary(store))).toEqual([]);

    const afterRemove = removeCustomSpellWord('XZFLANGEBLK', store);
    expect(afterRemove).toEqual([]);
  });

  it('routes styles and spell into modeless ToolDock IDs', () => {
    expect(isToolPanelId('styles')).toBe(true);
    expect(isToolPanelId('spell')).toBe(true);
  });

  it('splits annotation_styles_qa cleanly out of advanced_annotate_gdt with ownerApproved=false pending sign-off', () => {
    const spec = FEATURE_REGISTRY.find((g) => g.id === 'annotation_styles_qa');
    expect(spec).toBeDefined();
    expect(spec?.commands).toEqual(['STYLE', 'DIMSTYLE', 'SPELL']);
    expect(spec?.primaryCommands).toEqual(['STYLE', 'DIMSTYLE', 'SPELL']);
    expect(spec?.ribbonTabs).toEqual(['annotate']);
    expect(spec?.l3TestLabVerified).toBe(true);
    expect(spec?.ownerApproved).toBe(false);
    expect(getFeatureForCommand('STYLE').id).toBe('annotation_styles_qa');
    expect(getFeatureForCommand('DIMSTYLE').id).toBe('annotation_styles_qa');
    expect(getFeatureForCommand('SPELL').id).toBe('annotation_styles_qa');
    // Stays in Preview until owner sign-off flips ownerApproved to true
    expect(isFeatureEnabled('annotation_styles_qa', false)).toBe(false);
    expect(isFeatureEnabled('annotation_styles_qa', true)).toBe(true);
  });
});
