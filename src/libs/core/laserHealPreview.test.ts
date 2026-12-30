// Laser-Heal (F-002) is released as a Preview feature (bank-f-002-03): the plan, its rules, the LASERHEAL command
// and the Output-tab entry only show with Settings → Show Preview / Experimental Features on, while Illustrator → Laser
// Studio (AILASER on Tools) and Laser Clean stay as they were in Core.
import { describe, expect, it } from 'vitest';
import ribbonSource from '../../components/Ribbon.tsx?raw';
import appSource from '../../App.tsx?raw';
import dialogSource from '../../components/AiToLaserDialog.tsx?raw';
import settingsSource from '../../components/Dialogs.tsx?raw';
import { startCommand } from '../../engine/commandRunner';
import { loadAppLanguage, type AppLanguage } from './i18n';
import {
  COMMAND_CATALOG,
  createBlankDocument,
  getFeatureForCommand,
  getFeatureSpec,
  getVisibleHelpArticles,
  hasVisibleRibbonLocation,
  localizeCommandMeta,
  isCommandInPreview,
  isCommandVisibleInUi,
  isFeatureEnabled,
  RIBBON_COMMAND_LOCATIONS,
  resolveCommandName,
  searchHelpContent,
} from './index';

describe('Laser-Heal Preview placement (bank-f-002-03)', () => {
  it('LASERHEAL is its own Preview command, no longer an alias of the Core AILASER', () => {
    expect(resolveCommandName('LASERHEAL')).toBe('LASERHEAL');
    const ailaser = COMMAND_CATALOG.find((c) => c.name === 'AILASER');
    expect(ailaser?.aliases).not.toContain('LASERHEAL');
    expect(ailaser?.description).not.toMatch(/Laser-Heal/i);
    expect(getFeatureForCommand('LASERHEAL').id).toBe('laser_heal');
    expect(isFeatureEnabled('laser_heal', false)).toBe(false);
    expect(isFeatureEnabled('laser_heal', true)).toBe(true);
    expect(isCommandInPreview('LASERHEAL')).toBe(true);
    expect(isCommandVisibleInUi('LASERHEAL', false)).toBe(false);
    expect(isCommandVisibleInUi('LASERHEAL', true)).toBe(true);
    // The Core studio itself is untouched: still graduated, still only Insert + Tools.
    expect(isCommandInPreview('AILASER')).toBe(false);
    expect(isCommandVisibleInUi('AILASER', false)).toBe(true);
    expect(getFeatureSpec('ai_laser_studio').ribbonTabs).toEqual(['insert', 'tools', 'output']);
    expect(getFeatureSpec('laser_heal').ribbonTabs).toEqual(['output']);
    // Not graduated: Ole approved Laser-Heal for release as Preview only (22/12).
    expect(getFeatureSpec('laser_heal').ownerApproved).toBe(false);
  });

  it('the Output-tab Export entry is the Preview LASERHEAL button; AILASER sits in Tools and in Parts, Laser & Nesting', () => {
    // ailaser-ukendt-lag-01: Laser Studio is also found with the other laser tools on Output, for a DXF too.
    expect(RIBBON_COMMAND_LOCATIONS.AILASER).toEqual([{ location: 'tools' }, { location: 'output' }]);
    expect(RIBBON_COMMAND_LOCATIONS.LASERHEAL).toEqual([{ location: 'output', feature: 'laser_heal' }]);
    expect(hasVisibleRibbonLocation('LASERHEAL', false, false)).toBe(false);
    expect(hasVisibleRibbonLocation('LASERHEAL', true, false)).toBe(true);
    expect(hasVisibleRibbonLocation('AILASER', false, false)).toBe(true);
    // Ribbon source: one LASERHEAL button behind feat('laser_heal'); AILASER in Tools and alongside Unfold on Output.
    // Laser file, Nest on Remnant and Box Maker already fill the preceding three rows.
    expect(ribbonSource.match(/cmd="LASERHEAL"/g)?.length).toBe(1);
    expect(ribbonSource.match(/cmd="AILASER"/g)?.length).toBe(2);
    expect(ribbonSource).toMatch(/\{feat\('laser_heal'\) && \(\s*<ToolBtn\s+cmd="LASERHEAL"/);
    // Core Output layout is unchanged: Laser Clean stays in the Split Parts / 2D Nesting column (no extra column), and
    // the Preview button fills the third row of the two-button Export DWG / DXF column, so Output does not widen and
    // clip at 1280 px with Preview on (sealed Suite 07 7.1).
    const col = (cmd: string): string => {
      const at = ribbonSource.indexOf(`cmd="${cmd}"`);
      const start = ribbonSource.lastIndexOf('<div className="ribbon-col">', at);
      return ribbonSource.slice(start, ribbonSource.indexOf('</div>', at));
    };
    expect(col('LASERCLEAN')).toContain('cmd="NEST"');
    expect(col('LASERCLEAN')).toContain('cmd="SPLITPARTS"');
    expect(col('LASERHEAL')).toContain('cmd="DXFOUT"');
    expect(col('LASERHEAL')).toContain('cmd="DWGOUT"');
    const outputAiLaser = ribbonSource.indexOf('cmd="AILASER"', ribbonSource.indexOf('cmd="FINGERBOX"'));
    const outputCol = ribbonSource.slice(ribbonSource.lastIndexOf('<div className="ribbon-col">', outputAiLaser), ribbonSource.indexOf('</div>', outputAiLaser));
    expect(col('LASERFILE')).toContain('cmd="NESTREMNANT"');
    expect(col('LASERFILE')).toContain('cmd="FINGERBOX"');
    expect(outputCol).toContain('cmd="UNFOLD"');
    expect(outputCol).not.toContain('cmd="LASERFILE"');
    expect(outputCol).not.toContain('cmd="LASERCLEAN"');
    expect(ribbonSource).not.toMatch(/feat\('dxf_laser_cleanup'\) \|\| feat\('laser_heal'\)/);
  });

  it('the Preview button is named Laser-Heal and Settings says where it is (bank-f-002-04, user test R1 1–2)', () => {
    // The button is found by its name: "Laser-Heal" (not a second "Illustrator → Laser"), in every UI language.
    expect(ribbonSource).toMatch(/cmd="LASERHEAL"\s+label="Laser-Heal"/);
    // The hint under the Preview switch shows only while Preview is ticked, so Core Settings is unchanged.
    expect(settingsSource).toMatch(
      /\{previewEnabled && \(\s*<p className="prop-hint"[^>]*data-testid="settings-preview-laser-heal">\s*\{__tr\("Laser-Heal requires Preview\. Click Output → Laser-Heal/,
    );
    const heal = getVisibleHelpArticles(true).find((a) => a.id === 'laser-heal');
    expect(heal?.steps[0]).toMatch(/Output → Laser-Heal \(under Export DXF\)/);
  });

  it('LASERHEAL opens the studio in Preview and is refused with a how-to in Core', () => {
    const res = startCommand('LASERHEAL', createBlankDocument(), new Set());
    expect(res.openDialog).toBe('aiToLaser');
    // App: the Core guard runs before the command opens anything, and the studio gets the Preview flag.
    expect(appSource).toMatch(/resolved === 'LASERHEAL' && !isFeatureEnabled\('laser_heal', showPreviewFeatures\)/);
    expect(appSource).toMatch(/laserHeal=\{isFeatureEnabled\('laser_heal', showPreviewFeatures\)\}/);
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

  it('Help: Core keeps the AILASER guide without Laser-Heal; Preview adds the Laser-Heal guide', () => {
    const core = getVisibleHelpArticles(false);
    expect(core.some((a) => a.id === 'laser-heal')).toBe(false);
    const coreStudio = core.find((a) => a.id === 'ai-to-laser-studio');
    expect(coreStudio).toBeDefined();
    const coreText = [coreStudio!.title, coreStudio!.summary, ...coreStudio!.steps, ...(coreStudio!.tips ?? [])].join('\n');
    expect(coreText).not.toMatch(/Laser-Heal|LASERHEAL|Apply plan/i);
    expect(coreText).toMatch(/Apply to Drawing/);
    expect(coreText).not.toMatch(/zero (fine )?detail/i);
    expect(coreStudio!.summary).toContain('simplify curves');
    const preview = getVisibleHelpArticles(true);
    const studio = preview.find((a) => a.id === 'ai-to-laser-studio')!;
    expect(studio.tips?.join(' ')).toMatch(/Laser-Heal.*dust.*micro-holes.*SCORE.*Ctrl\+Z/);
    const heal = preview.find((a) => a.id === 'laser-heal');
    expect(heal?.relatedCommands).toContain('LASERHEAL');
    expect(heal?.steps.join(' ')).toMatch(/Show Preview \/ Experimental Features/);
    // Search: "laser-heal" finds nothing in Core, the guide in Preview.
    expect(searchHelpContent('laser-heal', COMMAND_CATALOG, false).articles.some((a) => a.id === 'laser-heal')).toBe(false);
    expect(searchHelpContent('laser-heal', COMMAND_CATALOG, true).articles.some((a) => a.id === 'laser-heal')).toBe(true);
    expect(searchHelpContent('LASERHEAL', COMMAND_CATALOG, false).commands.some((c) => c.name === 'LASERHEAL')).toBe(false);
  });
  it('help names LASERHEAL and the Preview setting in the reader\'s language (bank-f-002-04, user test R1 B1/S1)', async () => {
    const ui = import.meta.glob<Record<string, string>>('../../locales/ui/*.json', { eager: true, import: 'default' });
    const help = import.meta.glob<unknown>('../../locales/help/*.json', { eager: true, import: 'default' });
    const heal = COMMAND_CATALOG.find((c) => c.name === 'LASERHEAL')!;
    const langs = Object.keys(ui).map((f) => f.replace(/^.*\/(\w+)\.json$/, '$1')).filter((l) => l !== 'en');
    expect(langs.length).toBe(12);
    for (const lang of langs) {
      const cat = ui[`../../locales/ui/${lang}.json`];
      await loadAppLanguage(lang as AppLanguage);
      // The command description in F1 Help › Commands (LASERCLEAN next to it is translated too).
      expect(localizeCommandMeta(heal, lang as AppLanguage).description, lang).not.toBe(heal.description);
      // The Laser-Heal guide tells the reader to turn on Preview with the names the Settings dialog shows.
      const studio = searchHelpContent('AILASER', COMMAND_CATALOG, true, lang as AppLanguage)
        .articles.find(a => a.id === 'ai-to-laser-studio');
      expect(studio?.tips?.join(' '), lang).toMatch(/Laser-Heal.*SCORE.*Ctrl\+Z/);
      const core = searchHelpContent('AILASER', COMMAND_CATALOG, false, lang as AppLanguage)
        .articles.find(a => a.id === 'ai-to-laser-studio');
      expect(core?.tips?.join(' '), lang).not.toContain('Laser-Heal');
      const text = JSON.stringify(help[`../../locales/help/${lang}.json`]);
      const step = text.match(/"[^"]*LASERHEAL[^"]*"/g)?.find((t) => t.includes('Preview')) ?? '';
      expect(step, lang).toContain(`${cat['Settings']} → ${cat['Show Preview / Experimental Features']}`);
      expect(step, lang).not.toContain('Settings → Show Preview / Experimental Features');
    }
  });
  it('the plan calls a user Abort "stopped", not "could not be analysed" (bank-f-002-04, user test R1 S6)', () => {
    const stopped = dialogSource.indexOf('item.error === tr("Stopped by you — nothing was changed.")');
    const failed = dialogSource.indexOf('tr("This file could not be analysed — see the error in the list.")');
    expect(stopped).toBeGreaterThan(0);
    expect(stopped).toBeLessThan(failed);
  });
});
