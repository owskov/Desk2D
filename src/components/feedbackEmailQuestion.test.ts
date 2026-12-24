import { beforeAll, describe, expect, it } from 'vitest';
import src from './FeedbackDialog.tsx?raw';
import resultPromptSrc from './ResultFeedbackPrompt.tsx?raw';
import { FEEDBACK_NO_EMAIL_KEYS, needsContactEmailQuestion } from './feedbackEmailQuestion';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from '../libs/core/i18n';

describe('Feedback dialog asks "Add your email?" before sending without one', () => {
  beforeAll(async () => {
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((lang) => loadAppLanguage(lang)));
  });

  it('asks only when the contact field is empty', () => {
    expect(needsContactEmailQuestion('')).toBe(true);
    expect(needsContactEmailQuestion('   ')).toBe(true);
    expect(needsContactEmailQuestion('\t\n')).toBe(true);
    expect(needsContactEmailQuestion('reply@example.com')).toBe(false);
    expect(needsContactEmailQuestion('  reply@example.com  ')).toBe(false);
  });

  it('treats an invalid address as typed, not as empty (it is sent and rejected as before)', () => {
    expect(needsContactEmailQuestion('not-an-email')).toBe(false);
    expect(needsContactEmailQuestion('a@b')).toBe(false);
  });

  it('has the question in plain words in all 13 languages', () => {
    expect(SUPPORTED_APP_LANGUAGES).toHaveLength(13);
    const en = Object.fromEntries(Object.values(FEEDBACK_NO_EMAIL_KEYS).map((k) => [k, tUi(k, 'en')]));
    expect(en).toEqual({
      'feedback.noEmail.title': 'Add your email?',
      'feedback.noEmail.text':
        'Remember your email so we can contact you about this report. Without it, the report is sent anonymously and we cannot reply.',
      'feedback.noEmail.add': 'Add email',
      'feedback.noEmail.send': 'Send without email',
    });
    expect(tUi(FEEDBACK_NO_EMAIL_KEYS.title, 'da')).toBe('Vil du tilføje din e-mail?');
    expect(tUi(FEEDBACK_NO_EMAIL_KEYS.add, 'da')).toBe('Tilføj e-mail');
    expect(tUi(FEEDBACK_NO_EMAIL_KEYS.send, 'da')).toBe('Send uden e-mail');
    expect(tUi(FEEDBACK_NO_EMAIL_KEYS.text, 'da')).toMatch(/^Husk din e-mail, så vi kan kontakte dig/);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const texts = Object.values(FEEDBACK_NO_EMAIL_KEYS).map((k) => tUi(k, lang, ''));
      for (const [i, text] of texts.entries()) {
        expect(text, `${lang}: ${Object.values(FEEDBACK_NO_EMAIL_KEYS)[i]}`).toBeTruthy();
        expect(text, `${lang}: no placeholder or markup`).not.toMatch(/[{}<>]/);
        if (lang !== 'en') expect(text, `${lang}: translated`).not.toBe(Object.values(en)[i]);
      }
      // The two buttons must not read the same.
      expect(texts[2], lang).not.toBe(texts[3]);
    }
  });

  it('is wired into FeedbackDialog with the discard question\'s overlay, and not into the result card', () => {
    expect(src).toContain('needsContactEmailQuestion(contactEmail)');
    expect(src).toContain('data-testid="feedback-email-question"');
    expect(src).toContain('data-testid="feedback-email-add"');
    expect(src).toContain('data-testid="feedback-email-send-anyway"');
    // Same accessible layer as "Discard your feedback?": alertdialog over an inert form.
    const question = src.slice(src.indexOf('data-testid="feedback-email-question"') - 400, src.indexOf('data-testid="feedback-email-question"'));
    expect(question).toContain('feedback-discard-card');
    expect(question).toContain('role="alertdialog"');
    expect(question).toContain('aria-modal="true"');
    expect(src).toMatch(/inert=\{questionOpen \|\| undefined\}/);
    for (const key of Object.values(FEEDBACK_NO_EMAIL_KEYS)) expect(src).toContain(`FEEDBACK_NO_EMAIL_KEYS.${key.split('.').pop()}`);
    expect(resultPromptSrc).not.toContain('feedbackEmailQuestion');
    expect(resultPromptSrc).not.toContain('feedback-email-question');
  });
});
