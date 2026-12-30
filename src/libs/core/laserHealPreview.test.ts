import { describe, expect, it } from 'vitest';
import ribbonSource from '../../components/Ribbon.tsx?raw';
import appSource from '../../App.tsx?raw';
import dialogSource from '../../components/AiToLaserDialog.tsx?raw';
import settingsSource from '../../components/Dialogs.tsx?raw';
import { startCommand } from '../../engine/commandRunner';
import {
  COMMAND_CATALOG,
  createBlankDocument,
  getVisibleHelpArticles,
  hasVisibleRibbonLocation,
  RIBBON_COMMAND_LOCATIONS,
} from './index';

describe('Laser Studio without the Laser-Heal plan', () => {
  it('keeps the normal studio and cleanup tools in both workspaces', () => {
    for (const preview of [false, true]) {
      expect(hasVisibleRibbonLocation('AILASER', preview, false)).toBe(true);
      expect(hasVisibleRibbonLocation('LASERCLEAN', preview, false)).toBe(true);
      expect(hasVisibleRibbonLocation('LASERHEAL', preview, false)).toBe(false);
      const articles = getVisibleHelpArticles(preview);
      expect(articles.some(a => a.id === 'laser-heal')).toBe(false);
      expect(articles.find(a => a.id === 'ai-to-laser-studio')?.tips?.join(' ')).not.toContain('Laser-Heal');
    }
    expect(RIBBON_COMMAND_LOCATIONS.AILASER).toEqual([{ location: 'tools' }, { location: 'output' }]);
    expect(COMMAND_CATALOG.some(c => c.name === 'LASERHEAL' || c.aliases.includes('LASERHEAL'))).toBe(false);
    expect(startCommand('LASERHEAL', createBlankDocument(), new Set()).openDialog).toBeUndefined();
    expect(startCommand('AILASER', createBlankDocument(), new Set()).openDialog).toBe('aiToLaser');
    expect(settingsSource).not.toContain('settings-preview-laser-heal');
    expect(ribbonSource).not.toMatch(/cmd="(?:LASERHEAL|LASERFILE)"/);
    expect(appSource).not.toContain('laserHeal=');
    expect(dialogSource).toContain('heal ? loadLaserHealPrefs() : null');
  });

  it('keeps the output tools grouped', () => {
    const col = (cmd: string): string => {
      const at = ribbonSource.indexOf(`cmd="${cmd}"`);
      const start = ribbonSource.lastIndexOf('<div className="ribbon-col">', at);
      return ribbonSource.slice(start, ribbonSource.indexOf('</div>', at));
    };
    expect(col('LASERCLEAN')).toContain('cmd="NEST"');
    expect(col('LASERCLEAN')).toContain('cmd="SPLITPARTS"');
    expect(col('FINGERBOX')).toContain('cmd="NESTREMNANT"');
    const outputAiLaser = ribbonSource.indexOf('cmd="AILASER"', ribbonSource.indexOf('cmd="FINGERBOX"'));
    const outputCol = ribbonSource.slice(ribbonSource.lastIndexOf('<div className="ribbon-col">', outputAiLaser), ribbonSource.indexOf('</div>', outputAiLaser));
    expect(outputCol).toContain('cmd="UNFOLD"');
    expect(outputCol).not.toContain('cmd="LASERFILE"');
    expect(outputCol).not.toContain('cmd="LASERCLEAN"');
  });

  it('the studio only shows the plan, its Apply button and its rules when laserHeal is on', () => {
    expect(dialogSource).toMatch(/renderSidePanel: heal \? renderHealPanel : undefined/);
    expect(dialogSource).toMatch(/footerButton: !heal/);
    expect(dialogSource).toMatch(/const cur = healOn \? applyLaserHealPlan\(optionsRef\.current, curPlan\) : optionsRef\.current;/);
    expect(dialogSource).toMatch(/heal \? applyLaserHealPlan\(options, plan\) : options/);
    // Core keeps its own gap / curve tolerance / bridge width / duplicates controls.
    for (const id of ['ailaser-close-gap', 'ailaser-curve-tol', 'ailaser-bridge-width', 'ailaser-remove-dups']) {
      expect(dialogSource).toContain(`data-testid="${id}"`);
    }
  });

  it('the plan calls a user Abort "stopped", not "could not be analysed" (bank-f-002-04, user test R1 S6)', () => {
    const stopped = dialogSource.indexOf('item.error === tr("Stopped by you — nothing was changed.")');
    const failed = dialogSource.indexOf('tr("This file could not be analysed — see the error in the list.")');
    expect(stopped).toBeGreaterThan(0);
    expect(stopped).toBeLessThan(failed);
  });
});
