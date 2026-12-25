import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DRAWING_TEMPLATES,
  createBlankDocument,
  createEmptyFloorPlanSheetMm,
  createFloorPlanSample,
  createWorkshopPartMm,
  loadAppLanguage,
  trUi,
} from '@core/index';
import type { StartupPreferences } from '@core/startupPreferences';
import { QuickSetup, StartupFields } from './QuickSetup';
import { FileMenuDropdown, NewTemplateMenu } from './FileActionsDialogs';
import { StatusBar } from './StatusBar';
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
    expect(enHtml).toContain('Parts & Workshop (mm, 1:1)');
    expect(enHtml).toContain('Architectural Floor Plan (mm)');
    expect(enHtml).toContain('Mechanical Mounting Flange (mm)');
    for (const tpl of DRAWING_TEMPLATES) {
      expect(enHtml).toContain(tpl.description);
    }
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
    expect(daHtml).toContain(trUi('Parts & Workshop (mm, 1:1)', 'da'));
    for (const tpl of DRAWING_TEMPLATES) {
      expect(daHtml).toContain(trUi(tpl.description, 'da'));
    }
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

  it('FileMenuDropdown places New from Template directly below New Blank Drawing with descriptions', () => {
    const noop = () => {};
    const html = decode(renderToStaticMarkup(
      createElement(UiLanguageProvider, { lang: 'en', children:
        createElement(FileMenuDropdown, {
          open: true,
          defaultTemplatesOpen: true,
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
    for (const tpl of DRAWING_TEMPLATES) {
      expect(html).toContain(tpl.label);
      expect(html).toContain(tpl.description);
    }
  });

  it('NewTemplateMenu separates Blank Templates, Sample Drawings, descriptions and Open Template File', () => {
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
    expect(html).toContain('Parts & Workshop (mm, 1:1)');
    expect(html).toContain('Sample Drawings');
    expect(html).toContain('Architectural Floor Plan (mm)');
    expect(html).toContain('Mechanical Mounting Flange (mm)');
    expect(html).toContain('Open Template File (.dwt / .f2dt)…');
    for (const tpl of DRAWING_TEMPLATES) {
      expect(html).toContain(tpl.description);
    }
    expect(html.indexOf('Blank Templates')).toBeLessThan(html.indexOf('Sample Drawings'));
    expect(html.indexOf('Sample Drawings')).toBeLessThan(html.indexOf('Open Template File (.dwt / .f2dt)…'));
  });

  it('StatusBar shows the active scale of each template (1:50 for floor plan, 1:1 for workshop/blank)', () => {
    const noop = () => {};
    const renderStatusScale = (doc: ReturnType<typeof createBlankDocument>) => {
      const html = decode(renderToStaticMarkup(createElement(StatusBar, {
        doc,
        selectedCount: 0,
        uiLang: 'en',
        onUpdateSettings: noop,
        onUpdateOsnap: noop,
        onSwitchSpace: noop,
        onOpenUnits: noop,
        onResetUcs: noop,
        onZoomExtents: noop,
      })));
      const match = /data-testid="status-scale-btn"[^>]*>([^<]+)</.exec(html);
      return match?.[1]?.trim() ?? '';
    };
    expect(renderStatusScale(createEmptyFloorPlanSheetMm('Plan1'))).toBe('1:50');
    expect(renderStatusScale(createFloorPlanSample())).toBe('1:50');
    expect(renderStatusScale(createWorkshopPartMm('Plate1'))).toBe('1:1');
    expect(renderStatusScale(createBlankDocument('Blank', 'mm'))).toBe('1:1');
  });
});
