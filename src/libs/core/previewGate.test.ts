import { describe, expect, it } from 'vitest';
import { buildCommandAliasMap, COMMAND_CATALOG, resolveCommandName } from './commands';
import {
  FEATURE_REGISTRY,
  getFeatureGroupLabel,
  getPreviewGateForCommand,
  isCommandVisibleInUi,
  isFeatureGraduated,
} from './featureRegistry';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trUi } from './i18n';
import { commandHistoryLine } from './commandDisplay';
import {
  previewGateButtonLabel,
  previewGateHistoryLine,
  previewGateLogLine,
  previewGateSummary,
} from './previewGate';

const tokensOf = (c: (typeof COMMAND_CATALOG)[number]) => [c.name, ...c.aliases].map((t) => t.toUpperCase());

describe('Preview gate in the Command Line (bank-f-055)', () => {
  it('walks the whole registry: every Preview-only command is gated while Preview is off, nothing else', () => {
    let gated = 0;
    for (const spec of FEATURE_REGISTRY) {
      for (const cmd of spec.commands) {
        // The command can be typed, so the gate sees it under its own name.
        expect(resolveCommandName(cmd), `${spec.id}: ${cmd} must resolve to itself`).toBe(cmd);
        const gate = getPreviewGateForCommand(cmd, false);
        if (isFeatureGraduated(spec)) {
          expect(gate, `${spec.id}: ${cmd} is Core and must never be gated`).toBeNull();
        } else {
          expect(gate?.id, `${spec.id}: ${cmd} is Preview-only and must be gated with Preview off`).toBe(spec.id);
          gated++;
        }
        expect(getPreviewGateForCommand(cmd, true), `${cmd} with Preview on`).toBeNull();
      }
    }
    expect(gated).toBeGreaterThan(20);
  });

  it('walks every catalog command and alias: the gate follows the command it opens, and Core aliases are never gated', () => {
    for (const meta of COMMAND_CATALOG) {
      for (const token of tokensOf(meta)) {
        const resolved = resolveCommandName(token);
        expect(resolved, token).toBeTruthy();
        const gate = getPreviewGateForCommand(resolved!, false);
        expect(gate === null, `${token} → ${resolved}`).toBe(isCommandVisibleInUi(resolved!, false));
        expect(getPreviewGateForCommand(resolved!, true), `${token} with Preview on`).toBeNull();
      }
    }
  });

  it('Core wins: any name or alias of a Core command opens a Core command', () => {
    for (const meta of COMMAND_CATALOG) {
      if (!isCommandVisibleInUi(meta.name, false)) continue;
      for (const token of tokensOf(meta)) {
        const resolved = resolveCommandName(token)!;
        expect(isCommandVisibleInUi(resolved, false), `Core token ${token} opens Preview command ${resolved}`).toBe(true);
      }
    }
  });

  it('Core wins when a Core and a Preview command share an alias, in either catalog order', () => {
    const isCore = (name: string) => name === 'CORECMD';
    const core = { name: 'CORECMD', aliases: ['SHARED'] };
    const preview = { name: 'PREVIEWCMD', aliases: ['SHARED', 'ONLYPREVIEW'] };
    for (const order of [[core, preview], [preview, core]]) {
      const map = buildCommandAliasMap(order, isCore);
      expect(map.get('SHARED')).toBe('CORECMD');
      expect(map.get('ONLYPREVIEW')).toBe('PREVIEWCMD');
      expect(map.get('PREVIEWCMD')).toBe('PREVIEWCMD');
    }
  });

  it('unknown or unregistered commands stay Core (never gated)', () => {
    expect(getPreviewGateForCommand('-LAYER', false)).toBeNull();
    expect(getPreviewGateForCommand('ZE', false)).toBeNull();
    expect(getPreviewGateForCommand('LINE', false)).toBeNull();
  });

  it('shows the notice, its history line and the button in all 13 languages, also after a language switch', async () => {
    const previewOnly = FEATURE_REGISTRY.filter((spec) => !isFeatureGraduated(spec));
    expect(previewOnly.length).toBeGreaterThan(5);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const button = previewGateButtonLabel(lang);
      if (lang === 'en') expect(button).toBe('Turn on Preview');
      else expect(button, lang).not.toBe('Turn on Preview');
      if (lang === 'da') expect(button).toBe('Slå Preview til');
      for (const spec of previewOnly) {
        const group = getFeatureGroupLabel(spec, lang);
        if (lang !== 'en') expect(group, `${lang}: group label "${spec.label}" is not translated`).not.toBe(spec.label);
        const cmd = spec.commands[0];
        const log = previewGateLogLine(cmd, spec);
        const summary = previewGateSummary(spec);
        for (const shown of [commandHistoryLine(log, lang), previewGateHistoryLine(log, lang) ?? '']) {
          expect(shown, `${lang} log`).toContain(cmd);
          expect(shown, `${lang} log`).toContain(group);
          expect(shown, `${lang} log names the button`).toContain(button);
          if (lang !== 'en') expect(shown, `${lang} log is translated`).not.toBe(log);
        }
        const shownSummary = commandHistoryLine(summary, lang);
        expect(shownSummary, `${lang} summary`).toContain(group);
        if (lang !== 'en') expect(shownSummary, `${lang} summary is translated`).not.toBe(summary);
      }
      // The Settings name in the history line is the one the Settings dialog shows.
      const settingsName = trUi('Show Preview / Experimental Features', lang);
      expect(previewGateHistoryLine(previewGateLogLine('TABLE', previewOnly[0]), lang), lang).toContain(settingsName);
    }
  });

  it('leaves other history lines alone', () => {
    expect(previewGateHistoryLine('LINE: Specify first point:', 'da')).toBeNull();
    expect(previewGateHistoryLine('X is a Preview feature (Unknown group). Preview is turned off: click “Turn on Preview”, or turn on “Show Preview / Experimental Features” in Settings.', 'da')).toBeNull();
  });
});
