import { describe, expect, it } from 'vitest';
import {
  COMMAND_CATALOG,
  FEATURE_GRADUATION_POLICY,
  FEATURE_REGISTRY,
  FeatureGroupSpec,
  getFeatureForCommand,
  getFeatureGraduationSummary,
  getVisibleRibbonTabs,
  isCommandInPreview,
  isCommandVisibleInUi,
  isFeatureEnabled,
  isFeatureGraduated,
  PreferenceStorageLike,
  readShowPreviewFeatures,
  SHOW_PREVIEW_FEATURES_STORAGE_KEY,
  writeShowPreviewFeatures,
} from './index';

function makeMemoryStorage(): PreferenceStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('Feature Maturity & Graduation Registry', () => {
  it('maps every command in COMMAND_CATALOG to exactly one feature group without duplicates', () => {
    const seen = new Map<string, string>();
    for (const spec of FEATURE_REGISTRY) {
      for (const cmd of spec.commands) {
        const up = cmd.toUpperCase();
        expect(seen.has(up), `Duplicate command mapping for ${up} in ${spec.id} and ${seen.get(up)}`).toBe(false);
        seen.set(up, spec.id);
      }
    }

    const unmapped: string[] = [];
    for (const meta of COMMAND_CATALOG) {
      if (!seen.has(meta.name.toUpperCase())) {
        unmapped.push(meta.name);
      }
    }
    expect(unmapped, `Unmapped COMMAND_CATALOG entries: ${unmapped.join(', ')}`).toEqual([]);
  });

  it('defaults to Core 2D Drafting UI with 5 Ribbon tabs and gates Preview tabs/commands', () => {
    expect(FEATURE_GRADUATION_POLICY).toBe('testlab_and_owner');
    expect(getVisibleRibbonTabs(false)).toEqual(['home', 'insert', 'annotate', 'view', 'output']);
    expect(getVisibleRibbonTabs(true)).toEqual([
      'home', 'insert', 'annotate', 'parametric', 'view', 'tools', 'output',
    ]);

    // Core drawing & graduated Nesting commands stay visible by default
    for (const cmd of ['LINE', 'PLINE', 'CIRCLE', 'ARC', 'RECTANG', 'TRIM', 'OFFSET', 'FILLET', 'DIMLINEAR', 'TEXT', 'LAYER', 'BLOCK', 'INSERT', 'PLOT', 'NEST']) {
      expect(isCommandVisibleInUi(cmd, false), `${cmd} should be visible in Core mode`).toBe(true);
      expect(isCommandInPreview(cmd), `${cmd} should not be Preview`).toBe(false);
    }

    // Non-core / pending-flow commands are hidden by default and visible when Preview mode is enabled
    for (const cmd of ['GEOMCONSTRAINT', 'DIMCONSTRAINT', 'GCODEOUT', 'KERFCOMP', 'TOOLPALETTES', 'APPLOAD', 'DWGCOMPARE', 'COUNT', 'DATAEXTRACTION', 'XREF', 'TABLE', 'TOLERANCE']) {
      expect(isCommandVisibleInUi(cmd, false), `${cmd} should be gated off by default`).toBe(false);
      expect(isCommandVisibleInUi(cmd, true), `${cmd} should be visible when Preview is ON`).toBe(true);
      expect(isCommandInPreview(cmd), `${cmd} should be marked Preview`).toBe(true);
    }
  });

  it('enforces two-key graduation (testlab_and_owner) now and supports testlab_only policy later', () => {
    const baseSpec: FeatureGroupSpec = {
      id: 'cam_nesting',
      label: 'CAM & Nesting',
      summary: 'Test spec',
      tier: 'preview',
      l3TestLabVerified: false,
      ownerApproved: false,
      commands: ['NEST'],
    };

    expect(isFeatureGraduated(baseSpec, 'testlab_and_owner')).toBe(false);
    expect(isFeatureGraduated({ ...baseSpec, l3TestLabVerified: true }, 'testlab_and_owner')).toBe(false);
    expect(isFeatureGraduated({ ...baseSpec, ownerApproved: true }, 'testlab_and_owner')).toBe(false);
    expect(isFeatureGraduated({ ...baseSpec, l3TestLabVerified: true, ownerApproved: true }, 'testlab_and_owner')).toBe(true);

    // Future standalone Test Lab policy
    expect(isFeatureGraduated({ ...baseSpec, l3TestLabVerified: true, ownerApproved: false }, 'testlab_only')).toBe(true);
    expect(isFeatureGraduated({ ...baseSpec, l3TestLabVerified: false, ownerApproved: true }, 'testlab_only')).toBe(false);
  });

  it('reports accurate feature graduation summary and command group lookup', () => {
    const summary = getFeatureGraduationSummary();
    expect(summary.coreGroups).toBe(2);
    expect(summary.totalGroups).toBe(FEATURE_REGISTRY.length);
    expect(summary.pendingPreviewGroups).toBe(FEATURE_REGISTRY.length - 2);
    expect(getFeatureForCommand('GEOMCONSTRAINT').id).toBe('parametric_constraints');
    expect(getFeatureForCommand('NEST').id).toBe('nesting_2d');
    expect(getFeatureForCommand('GCODEOUT').id).toBe('cam_nesting');
    expect(getFeatureForCommand('TOOLPALETTES').id).toBe('symbol_library');
    expect(isFeatureEnabled('core_drafting', false)).toBe(true);
    expect(isFeatureEnabled('nesting_2d', false)).toBe(true);
    expect(isFeatureEnabled('cam_nesting', false)).toBe(false);
    expect(isFeatureEnabled('parametric_constraints', false)).toBe(false);
    expect(isFeatureEnabled('parametric_constraints', true)).toBe(true);
  });

  it('persists Preview Features preference safely and defaults to false', () => {
    const store = makeMemoryStorage();
    expect(readShowPreviewFeatures(store)).toBe(false);
    expect(readShowPreviewFeatures(null)).toBe(false);

    expect(writeShowPreviewFeatures(true, store)).toBe(true);
    expect(store.getItem(SHOW_PREVIEW_FEATURES_STORAGE_KEY)).toBe('1');
    expect(readShowPreviewFeatures(store)).toBe(true);

    expect(writeShowPreviewFeatures(false, store)).toBe(false);
    expect(store.getItem(SHOW_PREVIEW_FEATURES_STORAGE_KEY)).toBe('0');
    expect(readShowPreviewFeatures(store)).toBe(false);
  });
});
