import { describe, expect, it } from 'vitest';
import ribbonSource from '../../components/Ribbon.tsx?raw';
import { POWER_EDIT_TOOLS } from './powerEditCatalog';
import { startCommand } from '../../engine/commandRunner';
import {
  COMMAND_CATALOG,
  createBlankDocument,
  filterCommandAutocompleteSuggestions,
  formatCommandAliasHint,
  formatCommandHintTooltip,
  formatRibbonButtonTitle,
  getFeatureForCommand,
  getVisibleRibbonTabs,
  getVisibleRibbonTargets,
  hasVisibleRibbonLocation,
  isCommandStartRejected,
  isReservedDashLayerToken,
  isShadowedByLispCommand,
  isFeatureEnabled,
  isShortPrefixOfOtherCommand,
  isTypeableCliToken,
  RIBBON_COMMAND_LOCATIONS,
  resolveCliRibbonTarget,
  resolveCommandName,
  searchCommands,
} from './index';

/**
 * Arrow-safe JSX opening-tag attribute extractor (handles `=>` and nested `{...}` expressions).
 */
function extractJsxTagAttrs(source: string, tagName: string): string[] {
  const results: string[] = [];
  const needle = `<${tagName}`;
  let idx = 0;
  while ((idx = source.indexOf(needle, idx)) !== -1) {
    const nextCh = source[idx + needle.length];
    if (nextCh && !/[\s/>]/.test(nextCh)) {
      idx += needle.length;
      continue;
    }
    let i = idx + needle.length;
    let braceDepth = 0;
    let quote: string | null = null;
    while (i < source.length) {
      const ch = source[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        i++;
        continue;
      }
      if (ch === '{') {
        braceDepth++;
        i++;
        continue;
      }
      if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        i++;
        continue;
      }
      if (braceDepth === 0 && ch === '>') {
        results.push(source.slice(idx + needle.length, i));
        idx = i + 1;
        break;
      }
      i++;
    }
    if (i >= source.length) break;
  }
  return results;
}

describe('commandHints — formatting & alias truthfulness', () => {
  it('formats prefix aliases with bold prefix and natural casing', () => {
    const line = formatCommandAliasHint('LINE');
    expect(line).toMatchObject({
      cmd: 'LINE',
      displayName: 'Line',
      boldPrefix: 'L',
      remainder: 'ine',
      separateAlias: null,
      primaryAlias: 'L',
      canTypeFullName: true,
    });

    expect(formatCommandAliasHint('PLINE')).toMatchObject({
      displayName: 'PLine',
      boldPrefix: 'PL',
      remainder: 'ine',
      separateAlias: null,
    });

    expect(formatCommandAliasHint('RECTANG')).toMatchObject({
      displayName: 'Rectang',
      boldPrefix: 'Rec',
      remainder: 'tang',
      separateAlias: null,
    });

    expect(formatCommandAliasHint('TRIM')).toMatchObject({
      displayName: 'Trim',
      boldPrefix: 'Tr',
      remainder: 'im',
      separateAlias: null,
    });

    // Equal-length tie-break: CO (prefix) wins over CP (non-prefix)
    expect(formatCommandAliasHint('COPY')).toMatchObject({
      displayName: 'Copy',
      boldPrefix: 'Co',
      remainder: 'py',
      primaryAlias: 'CO',
    });

    expect(formatCommandAliasHint('MATCHPROP')).toMatchObject({
      displayName: 'MatchProp',
      boldPrefix: 'Ma',
      remainder: 'tchProp',
    });
  });

  it('formats non-prefix aliases cleanly beside the command name', () => {
    expect(formatCommandAliasHint('EXPLODE')).toMatchObject({
      displayName: 'Explode',
      boldPrefix: '',
      remainder: 'Explode',
      separateAlias: 'X',
      primaryAlias: 'X',
    });

    expect(formatCommandAliasHint('DIMLINEAR')).toMatchObject({
      displayName: 'DimLinear',
      boldPrefix: '',
      remainder: 'DimLinear',
      separateAlias: 'DLI',
    });

    expect(formatCommandAliasHint('MTEXT')).toMatchObject({
      displayName: 'MText',
      boldPrefix: '',
      remainder: 'MText',
      separateAlias: 'T',
    });

    expect(formatCommandAliasHint('TEXT')).toMatchObject({
      displayName: 'Text',
      boldPrefix: '',
      remainder: 'Text',
      separateAlias: 'DT',
    });
  });

  it('ignores built-in aliases longer than or equal to the command name and uses web-safe Alt+N for NEW', () => {
    expect(formatCommandAliasHint('ZE')).toMatchObject({
      displayName: 'ZE',
      primaryAlias: null,
      separateAlias: null,
    });
    expect(formatCommandAliasHint('SAVE')).toMatchObject({
      displayName: 'Save',
      primaryAlias: null,
      shortcut: 'Ctrl+S',
    });
    expect(formatCommandAliasHint('NEW')).toMatchObject({
      displayName: 'New',
      primaryAlias: null,
      // In Node / web browser (without Tauri desktop bridge), NEW binds Alt+N
      shortcut: 'Alt+N',
    });
    expect(formatCommandAliasHint('RAY')).toMatchObject({
      displayName: 'Ray',
      primaryAlias: null,
    });
    expect(formatCommandAliasHint('UCS')).toMatchObject({
      displayName: 'UCS',
      primaryAlias: null,
    });
  });

  it('handles special QAT single-step Undo token U truthfully and skips non-catalog commands', () => {
    expect(formatCommandAliasHint('U')).toMatchObject({
      cmd: 'U',
      displayName: 'U',
      boldPrefix: 'U',
      remainder: '',
      shortcut: 'Ctrl+Z',
    });
    expect(formatCommandAliasHint('U', { U: 'LINE' })).toBeNull();
    expect(formatCommandAliasHint('PNG')).toBeNull();
    expect(formatCommandAliasHint('OPEN')).toBeNull();
    expect(formatCommandAliasHint('DOESNOTEXIST')).toBeNull();
  });

  it('rejects untypeable customAliases (whitespace, leading paren, transparent quote, reserved -LAYER/-LA)', () => {
    expect(isTypeableCliToken('LN')).toBe(true);
    expect(isTypeableCliToken('MY LINE')).toBe(false);
    expect(isTypeableCliToken('(BOGUS)')).toBe(false);
    expect(isTypeableCliToken("'ZOOM")).toBe(false);
    expect(isReservedDashLayerToken('-LAYER')).toBe(true);
    expect(isReservedDashLayerToken('-LA')).toBe(true);
    expect(isTypeableCliToken('-LAYER')).toBe(false);
    expect(isTypeableCliToken('-LA')).toBe(false);

    // Untypeable or reserved custom aliases must be ignored in favor of the valid built-in alias
    const hint = formatCommandAliasHint('LINE', {
      'MY LINE': 'LINE',
      '(BOGUS)': 'LINE',
    });
    expect(hint).toMatchObject({
      cmd: 'LINE',
      boldPrefix: 'L',
      remainder: 'ine',
      primaryAlias: 'L',
    });

    // -LA -> CIRCLE must never teach -LA (CLI always intercepts -LA as command-line layer prompt)
    const circleHint = formatCommandAliasHint('CIRCLE', { '-LA': 'CIRCLE' });
    expect(circleHint).toMatchObject({
      cmd: 'CIRCLE',
      boldPrefix: 'C',
      remainder: 'ircle',
      primaryAlias: 'C',
    });
  });

  it('classifies real startCommand engine outputs fail-closed without regex fragility', () => {
    const emptyDoc = createBlankDocument();
    const emptySel = new Set<string>();

    // Accepted log-only / zero-diff inquiry commands (explicit executed: true)
    expect(isCommandStartRejected(startCommand('REGEN', emptyDoc, emptySel))).toBe(false);
    expect(isCommandStartRejected(startCommand('AUDIT', emptyDoc, emptySel))).toBe(false);
    expect(isCommandStartRejected(startCommand('HATCHLEAKS', emptyDoc, emptySel))).toBe(false);
    expect(isCommandStartRejected(startCommand('DIMAUTOSPACE', emptyDoc, emptySel))).toBe(false);

    // Rejected engine preconditions (empty selection / missing dimension / no touching endpoints)
    // GROUP now starts the shared selection step before any objects are picked.
    expect(isCommandStartRejected(startCommand('GROUP', emptyDoc, emptySel))).toBe(false);
    expect(isCommandStartRejected(startCommand('UNGROUP', emptyDoc, emptySel))).toBe(false);
    expect(isCommandStartRejected(startCommand('DIMCONTINUE', emptyDoc, emptySel))).toBe(true);
    expect(isCommandStartRejected(startCommand('DIMBASELINE', emptyDoc, emptySel))).toBe(true);
    // QDIM is verb-first (AGENTS.md §7.1): with nothing selected it asks for objects instead of rejecting.
    expect(isCommandStartRejected(startCommand('QDIM', emptyDoc, emptySel))).toBe(false);
    const list = startCommand('LIST', emptyDoc, emptySel);
    expect(list.nextState?.mode).toBe('SELECT');
    expect(isCommandStartRejected(list)).toBe(false);
    // AGENTS.md §7.1: REGION/booleans now ask for a selection instead of stopping (verb-first).
    expect(isCommandStartRejected(startCommand('REGION', emptyDoc, emptySel))).toBe(false);

    // Explicit rejected: true escape hatch
    expect(isCommandStartRejected({ nextState: null, executed: true, rejected: true })).toBe(true);
    expect(isCommandStartRejected(startCommand('LINE', emptyDoc, emptySel))).toBe(false);
    expect(isCommandStartRejected(startCommand('QSELECT', emptyDoc, emptySel))).toBe(false);
  });

  it('respects tab-registered AutoLISP c:* shadowing in both Ribbon hints and CLI preview', () => {
    const lispShadowL = { L: 'L' };
    expect(isShadowedByLispCommand('l', lispShadowL)).toBe(true);
    expect(isShadowedByLispCommand('c:l', lispShadowL)).toBe(true);
    expect(isShadowedByLispCommand('line', lispShadowL)).toBe(false);

    // When (defun c:l () ...) is loaded, LINE hint must NOT teach L (L runs custom LISP!)
    expect(formatCommandAliasHint('LINE', undefined, lispShadowL)).toMatchObject({
      cmd: 'LINE',
      displayName: 'Line',
      boldPrefix: '',
      remainder: 'Line',
      primaryAlias: null,
    });

    // When both c:line and c:l are loaded, return null (neither invokes built-in LINE) and drop misleading tooltip parens
    expect(formatCommandAliasHint('LINE', undefined, { LINE: 'LINE', L: 'L' })).toBeNull();
    expect(
      formatRibbonButtonTitle('Line', 'LINE', 'en', undefined, undefined, true, { LINE: 'LINE', L: 'L' }),
    ).toBe('Line');

    // Typing 'l' in CLI must NOT highlight Ribbon Line when c:l takes priority
    const coreTabs = getVisibleRibbonTabs(false);
    expect(
      resolveCliRibbonTarget({
        rawText: 'l',
        suggestions: searchCommands('l', 7),
        userPickedAuto: false,
        selectedAuto: 0,
        lispCommands: lispShadowL,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();

    // Arrow-picking LINE when c:line is loaded must NOT highlight Ribbon Line
    const lineMeta = COMMAND_CATALOG.find((c) => c.name === 'LINE')!;
    expect(
      resolveCliRibbonTarget({
        rawText: 'line',
        suggestions: [lineMeta],
        userPickedAuto: true,
        selectedAuto: 0,
        lispCommands: { LINE: 'LINE' },
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();

    // Autocomplete filtering: hides shadowed aliases & switches submitToken or omits fully shadowed rows
    const withShadowedL = filterCommandAutocompleteSuggestions([lineMeta], { L: 'LAYER' });
    expect(withShadowedL).toHaveLength(1);
    expect(withShadowedL[0].submitToken).toBe('LINE');
    expect(withShadowedL[0].validAliases).toEqual([]);

    // With c:line registered (but not c:l), LINE row submits 'L' so Enter/click truly executes built-in LINE
    const withLispLine = filterCommandAutocompleteSuggestions([lineMeta], undefined, { LINE: 'LINE' });
    expect(withLispLine).toHaveLength(1);
    expect(withLispLine[0].submitToken).toBe('L');
    expect(withLispLine[0].validAliases).toEqual(['L']);

    // With BOTH c:line and c:l registered, LINE row is omitted (neither executes built-in LINE)
    expect(filterCommandAutocompleteSuggestions([lineMeta], undefined, { LINE: 'LINE', L: 'L' })).toEqual([]);
  });

  it('respects customAliases overrides and filters shadowed built-in aliases', () => {
    // User defines custom alias LN -> LINE
    const custom = formatCommandAliasHint('LINE', { LN: 'LINE' });
    expect(custom).toMatchObject({
      cmd: 'LINE',
      displayName: 'Line',
      separateAlias: 'LN',
      primaryAlias: 'LN',
    });

    // User shadows built-in L -> LAYER: LINE must NOT suggest L!
    const shadowed = formatCommandAliasHint('LINE', { L: 'LAYER' });
    expect(shadowed).toMatchObject({
      cmd: 'LINE',
      displayName: 'Line',
      boldPrefix: '',
      separateAlias: null,
      primaryAlias: null,
    });

    // User overrides LINE itself with no alternate alias -> return null (never teach broken text)
    expect(formatCommandAliasHint('LINE', { LINE: 'CIRCLE', L: 'CIRCLE' })).toBeNull();

    // User overrides LINE itself, but defines LN -> LINE -> teach LN only
    expect(formatCommandAliasHint('LINE', { LINE: 'CIRCLE', L: 'CIRCLE', LN: 'LINE' })).toMatchObject({
      cmd: 'LINE',
      displayName: 'LN',
      boldPrefix: 'LN',
      remainder: '',
      canTypeFullName: false,
    });
  });

  it('verifies every catalog command hint round-trips cleanly through resolveCommandName', () => {
    for (const meta of COMMAND_CATALOG) {
      const hint = formatCommandAliasHint(meta.name);
      expect(hint).not.toBeNull();
      if (!hint) continue;
      expect(resolveCommandName(hint.cmd)).toBe(meta.name);
      if (hint.primaryAlias) {
        expect(hint.primaryAlias.length).toBeLessThan(meta.name.length);
        expect(resolveCommandName(hint.primaryAlias)).toBe(meta.name);
      }
      if (hint.boldPrefix) {
        expect(hint.boldPrefix + hint.remainder).toBe(hint.displayName);
      }
    }
  });

  it('formats EN and DA tooltips cleanly', () => {
    const line = formatCommandAliasHint('LINE')!;
    expect(formatCommandHintTooltip(line, 'en')).toBe('Command line: Type Line or L');
    expect(formatCommandHintTooltip(line, 'da')).toBe('Kommandolinje: Skriv Line eller L');
    expect(formatRibbonButtonTitle('Line', 'LINE', 'en', undefined, undefined, true)).toBe('Line — Type Line or L');
    expect(formatRibbonButtonTitle('Line', 'LINE', 'da', undefined, undefined, true)).toBe('Line — Skriv Line eller L');
    expect(formatRibbonButtonTitle('Line', 'LINE', 'en', undefined, undefined, false)).toBe('Line (LINE)');
  });
});

describe('commandHints — CLI to Ribbon resolution & visibility gating', () => {
  it('matches exact aliases, unambiguous prefixes, and truthful arrow-picked suggestions without description guessing', () => {
    const coreTabs = getVisibleRibbonTabs(false);
    // Exact alias
    expect(
      resolveCliRibbonTarget({
        rawText: 'l',
        suggestions: searchCommands('l', 7),
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBe('LINE');

    // Short-prefix adaptive debounce classifier: 'l' prefixes LAYER/LEADER/LIST, 'line' does not
    expect(isShortPrefixOfOtherCommand('l', 'LINE', undefined, false)).toBe(true);
    expect(isShortPrefixOfOtherCommand('line', 'LINE', undefined, false)).toBe(false);

    // Single-step QAT Undo matches 'u', NOT interactive 'undo' / 'undo 2'
    expect(
      resolveCliRibbonTarget({
        rawText: 'u',
        suggestions: searchCommands('u', 7),
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBe('U');
    expect(
      resolveCliRibbonTarget({
        rawText: 'undo',
        suggestions: searchCommands('undo', 7),
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();
    expect(
      resolveCliRibbonTarget({
        rawText: 'undo 2',
        suggestions: [],
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();

    // Unambiguous prefix. 'lin' is both LINE and LINETYPE (stregtype-indgang-01), so it no longer jumps.
    expect(
      resolveCliRibbonTarget({
        rawText: 'circ',
        suggestions: searchCommands('circ', 7),
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBe('CIRCLE');
    expect(
      resolveCliRibbonTarget({
        rawText: 'lin',
        suggestions: searchCommands('lin', 7),
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();

    // Remapped customAliases: arrow-picking LINE with { LINE: 'CIRCLE' } and typing 'circ' with { CIRCLE: 'LINE' } follow the remap!
    const lineMeta = COMMAND_CATALOG.find((c) => c.name === 'LINE')!;
    expect(
      resolveCliRibbonTarget({
        rawText: 'line',
        suggestions: [lineMeta],
        userPickedAuto: true,
        selectedAuto: 0,
        customAliases: { LINE: 'CIRCLE' },
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBe('CIRCLE');
    expect(
      resolveCliRibbonTarget({
        rawText: 'circ',
        suggestions: searchCommands('circ', 7, { CIRCLE: 'LINE' }),
        userPickedAuto: false,
        selectedAuto: 0,
        customAliases: { CIRCLE: 'LINE' },
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBe('LINE');

    // Ambiguous prefix returns null (no jumping across Ribbon)
    expect(
      resolveCliRibbonTarget({
        rawText: 'dim',
        suggestions: searchCommands('dim', 7),
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();

    // Description substring ('bevel' matches CHAMFER description) NEVER triggers live highlight
    expect(
      resolveCliRibbonTarget({
        rawText: 'bevel',
        suggestions: searchCommands('bevel', 7),
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();

    // Arrow-picked suggestion wins immediately
    const sugs = searchCommands('dim', 7);
    expect(
      resolveCliRibbonTarget({
        rawText: 'dim',
        suggestions: sugs,
        userPickedAuto: true,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBe(sugs[0].name);

    // LISP, transparent, and reserved dash-layer commands do not trigger live highlight
    expect(
      resolveCliRibbonTarget({
        rawText: '(line 0 0)',
        suggestions: [],
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();
    expect(
      resolveCliRibbonTarget({
        rawText: "'ze",
        suggestions: [],
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();
    expect(
      resolveCliRibbonTarget({
        rawText: '-LAYER',
        suggestions: [],
        userPickedAuto: false,
        selectedAuto: 0,
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();
    expect(
      resolveCliRibbonTarget({
        rawText: '-LA',
        suggestions: [],
        userPickedAuto: false,
        selectedAuto: 0,
        customAliases: { '-LA': 'CIRCLE' },
        showPreviewFeatures: false,
        aiEnabled: false,
        visibleTabs: coreTabs,
      }),
    ).toBeNull();
  });

  it('respects preview feature gating, AI gating, and suppresses off-tab indicators when already visible', () => {
    const coreTabs = getVisibleRibbonTabs(false);
    const allTabs = getVisibleRibbonTabs(true);

    // NEST graduated to Core (visible on Output + Tools by default, and Output + Tools when Preview is ON)
    expect(hasVisibleRibbonLocation('NEST', false, false, coreTabs)).toBe(true);
    expect(getVisibleRibbonTargets('NEST', 'home', coreTabs, false, false)).toEqual({
      hasVisibleButton: false,
      highlightTabs: ['output', 'tools'],
    });
    expect(hasVisibleRibbonLocation('NEST', true, false, allTabs)).toBe(true);
    expect(getVisibleRibbonTargets('NEST', 'home', allTabs, true, false)).toEqual({
      hasVisibleButton: false,
      highlightTabs: ['output', 'tools'],
    });
    expect(getVisibleRibbonTargets('NEST', 'output', allTabs, true, false)).toEqual({
      hasVisibleButton: true,
      highlightTabs: [],
    });

    // GCODEOUT remains preview-gated
    expect(hasVisibleRibbonLocation('GCODEOUT', false, false, coreTabs)).toBe(false);
    expect(hasVisibleRibbonLocation('GCODEOUT', true, false, allTabs)).toBe(true);

    for (const command of ['AICHAT', 'AICONNECT', 'AISCRIPT']) {
      expect(hasVisibleRibbonLocation(command, false, true, allTabs)).toBe(false);
      expect(hasVisibleRibbonLocation(command, true, false, allTabs)).toBe(false);
      expect(hasVisibleRibbonLocation(command, true, true, allTabs)).toBe(true);
    }

    // HATCH is on Home AND Insert: when on Home, suppress Insert tab highlight!
    expect(getVisibleRibbonTargets('HATCH', 'home', coreTabs, false, false)).toEqual({
      hasVisibleButton: true,
      highlightTabs: [],
    });

    // DIMALIGNED is only on Annotate: when on Home, highlight Annotate tab
    expect(getVisibleRibbonTargets('DIMALIGNED', 'home', coreTabs, false, false)).toEqual({
      hasVisibleButton: false,
      highlightTabs: ['annotate'],
    });
  });

  it('keeps RIBBON_COMMAND_LOCATIONS strictly in sync with Ribbon.tsx per tab AND featureRegistry (anti-drift check)', () => {
    const stripMarker = '<div className="cad-ribbon-strip">';
    const stripIdx = ribbonSource.indexOf(stripMarker);
    expect(stripIdx).toBeGreaterThan(0);

    // Split Ribbon.tsx into QAT/topbar section + each `{activeTab === '<tab>'` section
    const tabOrder = ['home', 'insert', 'annotate', 'parametric', 'view', 'tools', 'poweredit', 'output'] as const;
    const sections: Array<{ location: 'qat' | (typeof tabOrder)[number]; body: string }> = [
      { location: 'qat', body: ribbonSource.slice(0, stripIdx) },
    ];
    const stripBody = ribbonSource.slice(stripIdx);
    const tabIndices = tabOrder.map((t) => ({
      tab: t,
      idx: stripBody.indexOf(`activeTab === '${t}'`),
    }));
    for (let i = 0; i < tabIndices.length; i++) {
      const start = tabIndices[i].idx;
      expect(start).toBeGreaterThanOrEqual(0);
      const end = i + 1 < tabIndices.length ? tabIndices[i + 1].idx : stripBody.length;
      sections.push({ location: tabIndices[i].tab, body: stripBody.slice(start, end) });
    }

    // Collect exact per-location command sets from Ribbon.tsx using arrow-safe JSX scanner
    const actualByCmd = new Map<string, Set<string>>();
    for (const sec of sections) {
      for (const attrs of extractJsxTagAttrs(sec.body, 'ToolBtn')) {
        if (/hintCmd=\{null\}/.test(attrs)) continue;
        const cmdMatch = /\bcmd="([^"]+)"/.exec(attrs);
        if (!cmdMatch) continue;
        const cmd = cmdMatch[1].toUpperCase();
        if (!actualByCmd.has(cmd)) actualByCmd.set(cmd, new Set());
        actualByCmd.get(cmd)!.add(sec.location);
      }
      // Power Edit groups are rendered from the POWER_EDIT_RIBBON_GROUPS catalog (one ToolBtn per tool).
      if (sec.body.includes('<PowerEditRibbonGroups')) {
        for (const tool of POWER_EDIT_TOOLS) {
          if (!actualByCmd.has(tool.cmd)) actualByCmd.set(tool.cmd, new Set());
          actualByCmd.get(tool.cmd)!.add(sec.location);
        }
      }
      // The Linetype choice is its own component with one LINETYPE button (stregtype-indgang-01).
      if (sec.body.includes('<LinetypePicker')) {
        if (!actualByCmd.has('LINETYPE')) actualByCmd.set('LINETYPE', new Set());
        actualByCmd.get('LINETYPE')!.add(sec.location);
      }
      for (const attrs of extractJsxTagAttrs(sec.body, 'RibbonHintButton')) {
        const cmdMatch = /\bhintCmd="([^"]+)"/.exec(attrs);
        if (!cmdMatch) continue;
        const cmd = cmdMatch[1].toUpperCase();
        if (!actualByCmd.has(cmd)) actualByCmd.set(cmd, new Set());
        actualByCmd.get(cmd)!.add(sec.location);
      }
    }

    // 1. Exact command-set parity
    const actualKeys = [...actualByCmd.keys()].sort();
    const mapKeys = Object.keys(RIBBON_COMMAND_LOCATIONS).sort();
    expect(actualKeys).toEqual(mapKeys);

    // 2. Exact per-tab / QAT location parity AND feature-gate alignment with featureRegistry
    for (const [cmd, entries] of Object.entries(RIBBON_COMMAND_LOCATIONS)) {
      const expectedLocs = [...new Set(entries.map((e) => e.location))].sort();
      const actualLocs = [...(actualByCmd.get(cmd) ?? [])].sort();
      expect({ cmd, actualLocs }).toEqual({ cmd, actualLocs: expectedLocs });

      const registryGroup = getFeatureForCommand(cmd === 'U' ? 'UNDO' : cmd);
      for (const entry of entries) {
        if (entry.feature) {
          expect(registryGroup?.id).toBe(entry.feature);
        }
      }
    }
  });

  it('keeps the floor-plan tools together on Home and out of the Wiring group', () => {
    const tabsOf = (cmd: string) => [...new Set((RIBBON_COMMAND_LOCATIONS[cmd] ?? []).map((e) => e.location))].sort();
    expect(tabsOf('MLINE')).toEqual(['home']);
    expect(tabsOf('WALLOPENING')).toEqual(['home']);
    expect(tabsOf('ROOMTAG')).toEqual(['home']);
    expect(tabsOf('TOOLPALETTES')).toEqual(['home', 'insert']);
    // One Home group holds Wall (MLINE), Door / Window (TOOLPALETTES), Wall Opening and Room Tag, in Core
    const start = ribbonSource.indexOf('data-testid="ribbon-group-floor-plan"');
    expect(start).toBeGreaterThan(0);
    const group = ribbonSource.slice(start, ribbonSource.indexOf('{tr("Floor Plan")}', start));
    for (const cmd of ['MLINE', 'TOOLPALETTES', 'WALLOPENING', 'ROOMTAG']) expect(group).toContain(`cmd="${cmd}"`);
    expect(isFeatureEnabled('symbol_library', false)).toBe(true);
    // The Annotate Wiring group keeps only the wire tools
    const wiringStart = ribbonSource.indexOf('data-testid="ribbon-group-smart-tools"');
    const wiring = ribbonSource.slice(wiringStart, ribbonSource.indexOf('{tr("Wiring")}', wiringStart));
    expect(wiring).not.toMatch(/WALLOPENING|ROOMTAG/);
  });
});
