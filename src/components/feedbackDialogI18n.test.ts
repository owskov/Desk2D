import { describe, expect, it } from 'vitest';
import src from './FeedbackDialog.tsx?raw';
import { BUG_CATEGORIES, FEATURE_CATEGORIES } from '../libs/core/diagnostics';
import { SUPPORTED_APP_LANGUAGES, trUi } from '../libs/core/i18n';

// The report dialog opened from a failed file open (and from Help) must follow the app language.
// Category ids and the English labels still go into the report itself for the maintainer.
const FORM_TEXT = [
  'Send Bug Report or Feature Request (FEEDBACK)',
  'What happened? (1–2 sentences is plenty)',
  'What would you like Desk2D to do?',
  'Example: Opened a 2024 DWG floor plan and the hatch fills disappeared after ZOOM extents.',
  'Example: Add batch export of all layouts to separate DXF files in one click.',
  'Send Bug Report',
  'Send Feature Request',
];

describe('FeedbackDialog follows the app language', () => {
  it('translates the form text and every area chip into Danish', () => {
    for (const text of [...FORM_TEXT, ...BUG_CATEGORIES.map((c) => c.label), ...FEATURE_CATEGORIES.map((c) => c.label)]) {
      if (text === 'CNC / Laser / CAM') continue;
      expect(trUi(text, 'da'), text).not.toBe(text);
    }
    expect(trUi('Area (1 click)', 'da')).toBe('Område (1 klik)');
  });

  it('has the strings in every supported language', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      for (const text of [...FORM_TEXT, ...BUG_CATEGORIES.map((c) => c.label)]) {
        expect(trUi(text, lang), `${lang}: ${text}`).toBeTruthy();
      }
    }
  });

  it('routes the visible labels through the translator', () => {
    // Danish keeps its own reviewed wording (categoryDa); every other language goes through the translator.
    expect(src).toContain('__tr(c.label)');
    for (const text of FORM_TEXT) {
      expect(src, text).toContain(`__tr('${text}')`);
    }
  });
});
