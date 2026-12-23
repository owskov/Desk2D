import { beforeAll, describe, expect, it } from 'vitest';
import { searchHelpContent } from './helpContent';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, loadHelpLocale, trUi, type AppLanguage } from './i18n';

// Skip and Esc in the startup Quick setup keep the chosen language and discard the other choices (App.tsx onSkip/onDismiss).
// The F1 Help must say so in every language and never claim that Skip only closes it "for this session".
const SESSION_WORDS = /session|sitzung|sesi[oó]n|sessione|sessie|økt|sesj|sessão|oturum|会话/i;

function quickSetupStep(lang: AppLanguage): string {
  const art = searchHelpContent('', [], true, lang).articles.find((a) => a.id === 'new-open-save');
  expect(art, `new-open-save in ${lang}`).toBeDefined();
  const step = art!.steps.find((s) => s.includes('UNITS') && s.includes('→'));
  expect(step, `Quick setup step in ${lang}`).toBeDefined();
  return step!;
}

describe('F1 Help: Quick setup Skip and Esc', () => {
  beforeAll(async () => {
    await Promise.all(SUPPORTED_APP_LANGUAGES.flatMap((l) => [loadAppLanguage(l), loadHelpLocale(l)]));
  });

  it.each([...SUPPORTED_APP_LANGUAGES])('%s: names the Skip button and Esc and does not say "only for this session"', (lang) => {
    const step = quickSetupStep(lang);
    expect(step).toContain(trUi('Skip', lang));
    expect(step).toContain('Esc');
    expect(step).not.toMatch(SESSION_WORDS);
  });

  it('English describes what is kept and what is discarded', () => {
    const step = quickSetupStep('en');
    expect(step).toContain('Skip or Esc keeps only the language you chose and discards the other choices.');
    expect(step).toContain('(there, Esc cancels without saving)');
  });
});
