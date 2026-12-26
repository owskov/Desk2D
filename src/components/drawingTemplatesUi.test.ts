import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { loadAppLanguage, trUi } from '@core/i18n';
import type { StartupPreferences } from '@core/startupPreferences';
import { QuickSetup, StartupFields } from './QuickSetup';
import { FileMenuDropdown, NewTemplateMenu } from './FileActionsDialogs';
import { UiLanguageProvider } from './UiLanguageContext';

const decode = (html: string) => html.replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');

const basePrefs = (overrides: Partial<StartupPreferences> = {}): StartupPreferences => ({
  drawing: 'sample',
  units: 'mm',
  theme: 'dark',
  language: 'en',
  configured: false,
  welcomeConfirmed: false,
  hideWelcome: false,
  ...overrides,
});

describe('drawing templates UI across Welcome, Settings, File menu, and + dropdown', () => {
  it('QuickSetup shows Blank Templates and Sample Drawings separately with all 5 names', async () => {
    await loadAppLanguage('da');
    const enHtml = decode(renderToStaticMarkup(createElement(QuickSetup, {
      value: basePrefs({ language: 'en' }),
      manual: false,
      onChange: () => {},
      onAccept: () => {},
      onDismiss: () => {},
      onSkip: () => {},
      usageCounterEnabled: false,
      onDisableUsage: () => {},
    })));
    expect(enHtml).toContain('Blank Templates');
    expect(enHtml).toContain('Sample Drawings');
    expect(enHtml).toContain('Blank Metric (mm)');
    expect(enHtml).toContain('Blank Imperial (in)');
    expect(enHtml).toContain('Empty Floor Plan Sheet (mm, 1:50)');
    expect(enHtml).toContain('Architectural Floor Plan (mm)');
    expect(enHtml).toContain('Mechanical Mounting Flange (mm)');
    expect(enHtml.indexOf('Blank Templates')).toBeLessThan(enHtml.indexOf('Sample Drawings'));

    const daHtml = decode(renderToStaticMarkup(createElement(QuickSetup, {
      value: basePrefs({ language: 'da' }),
      manual: false,
      onChange: () => {},
      onAccept: () => {},
      onDismiss: () => {},
      onSkip: () => {},
      usageCounterEnabled: false,
      onDisableUsage: () => {},
    })));
    expect(daHtml).toContain(trUi('Blank Templates', 'da'));
    expect(daHtml).toContain(trUi('Sample Drawings', 'da'));
    expect(daHtml).toContain(trUi('Empty Floor Plan Sheet (mm, 1:50)', 'da'));
  });

  it('StartupFields in Settings uses grouped optgroups for Blank Templates and Sample Drawings', () => {
    const html = decode(renderToStaticMarkup(createElement(StartupFields, {
      value: basePrefs({ drawing: 'floorplan-empty-mm' }),
      onChange: () => {},
    })));
    expect(html).toContain('<optgroup label="Blank Templates">');
    expect(html).toContain('<optgroup label="Sample Drawings">');
    expect(html).toContain('Empty Floor Plan Sheet (mm, 1:50)');
  });

  it('FileMenuDropdown places New from Template directly below New Blank Drawing', () => {
    const noop = () => {};
    const html = decode(renderToStaticMarkup(
      createElement(UiLanguageProvider, { lang: 'en', children:
        createElement(FileMenuDropdown, {
          open: true,
          anchorRect: null,
          onClose: noop,
          uiLang: 'en',
          activeSaveFormat: 'f2d',
          tabCount: 1,
          dirtyTabCount: 0,
          closableSavedTabCount: 0,
          hasAutosave: false,
          onNewBlank: noop,
          onNewFromTemplate: noop,
          onOpenTemplateFile: noop,
          onOpenFiles: noop,
          onSave: noop,
          onOpenSaveAs: noop,
          onSaveAll: noop,
          onSaveAllToFolder: noop,
          onSaveTemplate: noop,
          onOpenPlot: noop,
          onOpenBatchPdf: noop,
          onOpenBatchExport: noop,
          onExportDwg: noop,
          onExportDxf: noop,
          onExportSvg: noop,
          onExportPng: noop,
          onExportETransmit: noop,
          onOpenRename: noop,
          onDuplicateTab: noop,
          onCloseActiveTab: noop,
          onCloseOtherTabs: noop,
          onCloseSavedTabs: noop,
          onCloseAllTabs: noop,
        }),
      }),
    ));
    const idxNew = html.indexOf('data-testid="file-menu-new"');
    const idxTpl = html.indexOf('data-testid="file-menu-new-from-template"');
    const idxOpen = html.indexOf('data-testid="file-menu-open"');
    expect(idxNew).toBeGreaterThan(-1);
    expect(idxTpl).toBeGreaterThan(idxNew);
    expect(idxOpen).toBeGreaterThan(idxTpl);
  });

  it('NewTemplateMenu separates Blank Templates, Sample Drawings and Open Template File', () => {
    const noop = () => {};
    const html = decode(renderToStaticMarkup(
      createElement(UiLanguageProvider, { lang: 'en', children:
        createElement(NewTemplateMenu, {
          open: true,
          anchorRect: null,
          position: null,
          uiLang: 'en',
          onClose: noop,
          onSelectTemplate: noop,
          onOpenTemplateFile: noop,
        }),
      }),
    ));
    expect(html).toContain('data-testid="new-template-menu"');
    expect(html).toContain('Blank Templates');
    expect(html).toContain('Empty Floor Plan Sheet (mm, 1:50)');
    expect(html).toContain('Sample Drawings');
    expect(html).toContain('Architectural Floor Plan (mm)');
    expect(html).toContain('Mechanical Mounting Flange (mm)');
    expect(html).toContain('Open Template File (.dwt / .f2dt)…');
    expect(html.indexOf('Blank Templates')).toBeLessThan(html.indexOf('Sample Drawings'));
    expect(html.indexOf('Sample Drawings')).toBeLessThan(html.indexOf('Open Template File (.dwt / .f2dt)…'));
  });
});
