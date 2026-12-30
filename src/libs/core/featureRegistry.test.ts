import { describe, expect, it } from 'vitest';
import ribbonSource from '../../components/Ribbon.tsx?raw';
import {
  COMMAND_CATALOG,
  FEATURE_GRADUATION_POLICY,
  FEATURE_REGISTRY,
  FeatureGroupSpec,
  filterVisibleRibbonTabs,
  getEffectiveRibbonTabs,
  getFeatureForCommand,
  getFeatureGraduationSummary,
  getRibbonTabLabel,
  getRibbonTabSummary,
  getVisibleRibbonTabs,
  getVisibleRibbonTabsForSpecs,
  isCommandInPreview,
  isCommandVisibleInUi,
  isFeatureEnabled,
  isFeatureGraduated,
  PreferenceStorageLike,
  readShowPreviewFeatures,
  RIBBON_COMMAND_LOCATIONS,
  RIBBON_TAB_ORDER,
  RibbonTabId,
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

  it('defaults to Core 2D Drafting UI and automatically derives visible Ribbon tabs from graduated groups', () => {
    expect(FEATURE_GRADUATION_POLICY).toBe('testlab_and_owner');
    // Graduated groups expose all 8 top-menu tabs by default (`parametric` via parametric_constraints, `poweredit` via power_edit_tools, `tools`/`output` via nesting_2d/compare_data_qa/sheets_publish_packaging/dxf_engrave_filename)
    expect(getVisibleRibbonTabs(false)).toEqual([
      'home', 'insert', 'annotate', 'parametric', 'view', 'tools', 'poweredit', 'output',
    ]);
    expect(getVisibleRibbonTabs(true)).toEqual([
      'home', 'insert', 'annotate', 'parametric', 'view', 'tools', 'poweredit', 'output',
    ]);

    // Core drawing & graduated feature commands stay visible by default
    for (const cmd of [
      'LINE', 'PLINE', 'CIRCLE', 'ARC', 'RECTANG', 'TRIM', 'OFFSET', 'FILLET', 'DIMLINEAR', 'TEXT', 'LAYER', 'BLOCK', 'INSERT', 'PLOT', 'NEST',
      'GEOMCONSTRAINT', 'DIMCONSTRAINT', 'TOOLPALETTES', 'DWGCOMPARE', 'COUNT', 'DATAEXTRACTION', 'XREF', 'BEDIT', 'ENGRAVETEXT', 'MVIEW', 'REVERSE', 'ISOPLANE',
      'REGION', 'UNION', 'SUBTRACT', 'INTERSECT', 'GRADIENT', 'SUPERHATCH', 'SPIRAL', 'SKETCH', 'SPLINECV', 'ELLIPSEARC', 'BLEND',
      'STYLE', 'DIMSTYLE', 'SPELL',
      'AIIMPORT', 'AILASER', 'FINDBLOCKS', 'APPLOAD', 'SCRIPT', 'JSRUN', 'ALIASEDIT', 'LASERCLEAN', 'ACADEMY', 'FINGERBOX',
    ]) {
      expect(isCommandVisibleInUi(cmd, false), `${cmd} should be visible in Core mode`).toBe(true);
      expect(isCommandInPreview(cmd), `${cmd} should not be Preview`).toBe(false);
    }

    // Remaining Preview-only commands are hidden by default and visible when Preview mode is enabled
    for (const cmd of ['AICHAT', 'AICONNECT', 'AISCRIPT', 'GCODEOUT', 'KERFCOMP', 'SPLITPARTS', 'TABLE', 'TOLERANCE', 'LASERHEAL']) {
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
      primaryCommands: ['NEST'],
      ribbonTabs: ['output'],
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
    expect(summary.graduatedPreviewGroups).toBe(17);
    expect(summary.totalGroups).toBe(FEATURE_REGISTRY.length);
    expect(summary.pendingPreviewGroups).toBe(FEATURE_REGISTRY.length - 19);
    expect(getFeatureForCommand('GEOMCONSTRAINT').id).toBe('parametric_constraints');
    expect(getFeatureForCommand('NEST').id).toBe('nesting_2d');
    expect(getFeatureForCommand('GCODEOUT').id).toBe('cam_nesting');
    expect(getFeatureForCommand('SPLITPARTS').id).toBe('split_parts');
    expect(getFeatureForCommand('TOOLPALETTES').id).toBe('symbol_library');
    expect(getFeatureForCommand('AIIMPORT').id).toBe('ai_laser_studio');
    expect(getFeatureForCommand('AILASER').id).toBe('ai_laser_studio');
    expect(isFeatureEnabled('core_drafting', false)).toBe(true);
    expect(isFeatureEnabled('nesting_2d', false)).toBe(true);
    expect(isFeatureEnabled('parametric_constraints', false)).toBe(true);
    expect(isFeatureEnabled('power_edit_tools', false)).toBe(true);
    expect(isFeatureEnabled('advanced_blocks_xref', false)).toBe(true);
    expect(isFeatureEnabled('dxf_engrave_filename', false)).toBe(true);
    expect(isFeatureEnabled('sheets_publish_packaging', false)).toBe(true);
    expect(isFeatureEnabled('view_drafting_aids', false)).toBe(true);
    expect(isFeatureEnabled('compare_data_qa', false)).toBe(true);
    expect(isFeatureEnabled('symbol_library', false)).toBe(true);
    expect(isFeatureEnabled('regions_boolean_curves', false)).toBe(true);
    expect(isFeatureEnabled('annotation_styles_qa', false)).toBe(true);
    expect(isFeatureEnabled('ai_laser_studio', false)).toBe(true);
    expect(isFeatureEnabled('find_blocks', false)).toBe(true);
    expect(isFeatureEnabled('cam_nesting', false)).toBe(false);
    expect(isFeatureEnabled('split_parts', false)).toBe(false);
    expect(isFeatureEnabled('split_parts', true)).toBe(true);
    expect(isFeatureEnabled('automation_scripting', false)).toBe(true);
    expect(isFeatureEnabled('dxf_laser_cleanup', false)).toBe(true);
    expect(getFeatureForCommand('LASERCLEAN').id).toBe('dxf_laser_cleanup');
    expect(isFeatureEnabled('laser_heal', false)).toBe(false);
    expect(getFeatureForCommand('LASERHEAL').id).toBe('laser_heal');
    expect(isFeatureEnabled('advanced_annotate_gdt', false)).toBe(false);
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

  it('guarantees every feature group has top-menu / Ribbon discoverability upon graduation (anti-drift gate)', () => {
    // 1. Every group declares valid non-empty primaryCommands & ribbonTabs, and graduating ANY single group
    //    automatically exposes its primaryCommands on a visible default-mode Ribbon tab (or QAT topbar).
    for (const spec of FEATURE_REGISTRY) {
      expect(spec.primaryCommands.length, `${spec.id} must declare at least one primaryCommand`).toBeGreaterThan(0);
      expect(spec.ribbonTabs.length, `${spec.id} must declare at least one ribbonTab`).toBeGreaterThan(0);
      const cmdSet = new Set(spec.commands.map((c) => c.toUpperCase()));
      for (const primary of spec.primaryCommands) {
        const up = primary.toUpperCase();
        expect(cmdSet.has(up), `${spec.id}.primaryCommands contains "${up}" which is not in ${spec.id}.commands`).toBe(true);
      }

      // Simulate graduating this group alone into default Core UI (`showPreviewFeatures = false`)
      const simulated = FEATURE_REGISTRY.map((g) =>
        g.id === spec.id ? { ...g, l3TestLabVerified: true, ownerApproved: true } : g,
      );
      const visibleCoreTabs = new Set<RibbonTabId>(getVisibleRibbonTabsForSpecs(simulated, false));

      for (const tab of spec.ribbonTabs) {
        expect(
          visibleCoreTabs.has(tab),
          `Graduating "${spec.id}" must reveal its declared Ribbon tab "${tab}" in Core mode (got: ${[...visibleCoreTabs].join(', ')})`,
        ).toBe(true);
      }

      for (const primary of spec.primaryCommands) {
        const locs = RIBBON_COMMAND_LOCATIONS[primary.toUpperCase()] ?? [];
        const visibleAfterGraduation = locs.some(
          (entry) => entry.location === 'qat' || visibleCoreTabs.has(entry.location),
        );
        expect(
          visibleAfterGraduation,
          `Graduated primary command "${primary}" (group "${spec.id}") has no visible top-menu/Ribbon button in Core mode!`,
        ).toBe(true);
      }
    }

    // 2. Keep Ribbon.tsx `feat('<groupId>')` tab usage 100% aligned with `spec.ribbonTabs`
    const stripMarker = '<div className="cad-ribbon-strip"';
    const stripIdx = ribbonSource.indexOf(stripMarker);
    expect(stripIdx).toBeGreaterThan(0);
    const stripBody = ribbonSource.slice(stripIdx);

    const tabSections = RIBBON_TAB_ORDER.map((tab, idx) => {
      const start = stripBody.indexOf(`activeTab === '${tab}'`);
      expect(start, `Missing activeTab === '${tab}' section in Ribbon.tsx`).toBeGreaterThanOrEqual(0);
      const end =
        idx + 1 < RIBBON_TAB_ORDER.length
          ? stripBody.indexOf(`activeTab === '${RIBBON_TAB_ORDER[idx + 1]}'`)
          : stripBody.length;
      return { tab, body: stripBody.slice(start, end) };
    });

    const actualTabsByGroup = new Map<string, Set<RibbonTabId>>();
    for (const { tab, body } of tabSections) {
      for (const m of body.matchAll(/feat\('([a-z0-9_]+)'\)/g)) {
        const gid = m[1];
        if (!actualTabsByGroup.has(gid)) actualTabsByGroup.set(gid, new Set());
        actualTabsByGroup.get(gid)!.add(tab);
      }
    }

    for (const spec of FEATURE_REGISTRY) {
      if (spec.id === 'core_drafting') continue;
      const actual = [...(actualTabsByGroup.get(spec.id) ?? [])].sort();
      const declared = [...spec.ribbonTabs].sort();
      expect(
        actual,
        `Ribbon.tsx feat('${spec.id}') tabs [${actual.join(', ')}] drifted from featureRegistry.ts ribbonTabs [${declared.join(', ')}]`,
      ).toEqual(declared);
    }
  });

  it('filters hidden top-menu tabs cleanly while guaranteeing at least one visible tab and localized labels', () => {
    const core = getVisibleRibbonTabs(false);
    expect(filterVisibleRibbonTabs(core, [])).toEqual(core);
    expect(filterVisibleRibbonTabs(core, ['insert', 'annotate', 'view', 'output'])).toEqual(['home', 'parametric', 'tools', 'poweredit']);
    // Fallback to 'home' if every available tab is marked hidden
    expect(filterVisibleRibbonTabs(core, core)).toEqual(['home']);
    // Newly revealed preview tabs remain visible unless explicitly hidden
    expect(getEffectiveRibbonTabs(true, ['insert', 'output'])).toEqual([
      'home', 'annotate', 'parametric', 'view', 'tools', 'poweredit',
    ]);
    for (const tab of RIBBON_TAB_ORDER) {
      expect(getRibbonTabLabel(tab, 'en').length).toBeGreaterThan(0);
      expect(getRibbonTabLabel(tab, 'da').length).toBeGreaterThan(0);
      expect(getRibbonTabSummary(tab, 'en').length).toBeGreaterThan(0);
      expect(getRibbonTabSummary(tab, 'da').length).toBeGreaterThan(0);
    }
  });
});
