import React, { useEffect, useId, useRef, useState } from 'react';
import {
  AppLanguage,
  buildResultFeedbackMeta,
  disableResultFeedback,
  isResultFeedbackEmailValid,
  RESULT_FEEDBACK_MAX_EMAIL,
  collectResultFeedbackTechnical,
  RESULT_FEEDBACK_MAX_COMMENT,
  RESULT_FEEDBACK_WORK_AREAS,
  ResultFeedbackRating,
  ResultFeedbackWorkArea,
  submitFeedbackMultipart,
  tUi,
} from '@core/index';

export type ResultFeedbackCloseReason = 'closed' | 'sent' | 'never';

export interface ResultFeedbackPromptProps {
  uiLang: AppLanguage;
  onClose: (reason: ResultFeedbackCloseReason) => void;
}

/**
 * Discreet, non-blocking question after a PDF export: "Did you get the result you wanted?" 👍/👎.
 * Never takes focus on its own and never blocks the canvas, dialogs, saving or closing. Escape closes it while
 * focus is inside, and focus goes back to where it came from. Nothing is sent until the user presses Send.
 */
export const ResultFeedbackPrompt: React.FC<ResultFeedbackPromptProps> = ({ uiLang, onClose }) => {
  const t = (key: string) => tUi(`resultFeedback.${key}`, uiLang);
  const id = useId();
  const rootRef = useRef<HTMLElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  /** Focus was inside when the content changed (Send / Don't ask again): keep it from falling to the page. */
  const focusInsideRef = useRef(false);
  const [rating, setRating] = useState<ResultFeedbackRating | null>(null);
  const [comment, setComment] = useState('');
  // Only in memory: never stored locally and only sent with this one answer.
  const [email, setEmail] = useState('');
  const [emailInvalid, setEmailInvalid] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const [withTech, setWithTech] = useState(false);
  const [workArea, setWorkArea] = useState<ResultFeedbackWorkArea>('unknown');
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error' | 'never'>('idle');
  const [announce, setAnnounce] = useState('');

  // Polite announcement for screen readers; the toast itself never moves focus.
  useEffect(() => {
    const timer = window.setTimeout(() => setAnnounce(tUi('resultFeedback.question', uiLang)), 150);
    return () => window.clearTimeout(timer);
  }, [uiLang]);

  const focusIsInside = () => {
    const root = rootRef.current;
    const active = document.activeElement;
    return !!root && (root.contains(active) || (focusInsideRef.current && (!active || active === document.body)));
  };

  /** Back to where focus came from; otherwise to the command line, the app's keyboard home. */
  const restoreFocus = () => {
    const root = rootRef.current;
    const back = returnFocusRef.current;
    if (back && back.isConnected && back !== document.body && !root?.contains(back)) {
      back.focus();
      if (document.activeElement === back) return;
    }
    document.querySelector<HTMLElement>('[data-testid="cli-input"]')?.focus();
  };

  const close = (reason: ResultFeedbackCloseReason) => {
    const hadFocus = focusIsInside();
    focusInsideRef.current = false;
    onClose(reason);
    if (hadFocus) restoreFocus();
  };

  useEffect(() => {
    if (status === 'sent' && focusInsideRef.current) closeBtnRef.current?.focus();
    if (status !== 'sent' && status !== 'never') return;
    const timer = window.setTimeout(() => close(status === 'sent' ? 'sent' : 'never'), status === 'sent' ? 4000 : 3000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const neverAgain = () => {
    const hadFocus = focusIsInside();
    disableResultFeedback();
    setStatus('never');
    setAnnounce(t('neverDone'));
    // The user is done with the question: give focus back now, the confirmation closes by itself.
    if (hadFocus) restoreFocus();
  };

  const technical = withTech ? collectResultFeedbackTechnical(workArea) : null;
  const platformLabel = (() => {
    if (!technical) return '';
    const [kind, os] = technical.platform.split(' · ');
    const kindKey = kind === 'Desktop app' ? 'platformDesktop' : kind === 'Local launcher' ? 'platformLauncher' : 'platformBrowser';
    return `${t(kindKey)} · ${os === 'Other' ? t('platformOther') : os}`;
  })();

  const send = async () => {
    if (!rating || status === 'sending' || status === 'sent') return;
    const wantsReply = comment.trim() !== '' && email.trim() !== '';
    if (wantsReply && !isResultFeedbackEmailValid(email)) {
      setEmailInvalid(true);
      emailRef.current?.focus();
      return;
    }
    focusInsideRef.current = focusIsInside();
    setStatus('sending');
    const res = await submitFeedbackMultipart({
      meta: buildResultFeedbackMeta({ rating, comment, technical, contactEmail: wantsReply ? email : undefined }),
      diagnostics: null,
      credentials: 'omit',
      timeoutMs: 15000,
    }).catch(() => ({ ok: false }));
    if (!rootRef.current) return;
    setStatus(res.ok ? 'sent' : 'error');
    setAnnounce(res.ok ? t('thanks') : t('error'));
  };

  const ratingButton = (value: ResultFeedbackRating, emoji: string) => (
    <button
      type="button"
      className={`result-feedback-toast__rate${rating === value ? ' is-selected' : ''}`}
      aria-pressed={rating === value}
      aria-label={t(value === 'up' ? 'yesAria' : 'noAria')}
      data-testid={`result-feedback-${value}`}
      disabled={status === 'sending' || status === 'sent'}
      onClick={() => {
        setRating(value);
        if (status === 'error') setStatus('idle');
      }}
    >
      <span aria-hidden="true">{emoji}</span> {t(value === 'up' ? 'yes' : 'no')}
    </button>
  );

  return (
    <aside
      ref={rootRef}
      className="result-feedback-toast"
      role="region"
      aria-labelledby={`${id}-q`}
      data-testid="result-feedback-prompt"
      onFocus={(e) => {
        const from = e.relatedTarget as HTMLElement | null;
        if (from && !e.currentTarget.contains(from)) returnFocusRef.current = from;
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close(status === 'sent' ? 'sent' : status === 'never' ? 'never' : 'closed');
        }
      }}
    >
      <span className="result-feedback-toast__sr" role="status" aria-live="polite">{announce}</span>
      <div className="result-feedback-toast__head">
        <h2
          className="result-feedback-toast__title"
          id={`${id}-q`}
          data-testid={status === 'sent' ? 'result-feedback-thanks' : status === 'never' ? 'result-feedback-never-done' : undefined}
        >
          {status === 'sent' ? t('thanks') : status === 'never' ? t('neverDone') : t('question')}
        </h2>
        <button
          ref={closeBtnRef}
          type="button"
          className="result-feedback-toast__close"
          aria-label={t('closeAria')}
          title={t('closeAria')}
          data-testid="result-feedback-close"
          onClick={() => close(status === 'sent' ? 'sent' : status === 'never' ? 'never' : 'closed')}
        >
          ×
        </button>
      </div>
      {status === 'sent' || status === 'never' ? null : (
        <>
          <p className="result-feedback-toast__context">{t('context')}</p>
          <div className="result-feedback-toast__rates" role="group" aria-labelledby={`${id}-q`}>
            {ratingButton('up', '👍')}
            {ratingButton('down', '👎')}
          </div>
          {rating && (
            <div className="result-feedback-toast__more">
              <label className="result-feedback-toast__label" htmlFor={`${id}-c`}>
                {t(rating === 'up' ? 'commentGood' : 'commentBad')}
              </label>
              <textarea
                id={`${id}-c`}
                className="result-feedback-toast__comment"
                data-testid="result-feedback-comment"
                rows={2}
                maxLength={RESULT_FEEDBACK_MAX_COMMENT}
                value={comment}
                disabled={status === 'sending'}
                onChange={(e) => setComment(e.target.value)}
              />
              {comment.trim() !== '' && (
                <>
                  <label className="result-feedback-toast__label" htmlFor={`${id}-e`}>{t('email')}</label>
                  <input
                    ref={emailRef}
                    id={`${id}-e`}
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    className="result-feedback-toast__email"
                    data-testid="result-feedback-email"
                    placeholder="name@example.com"
                    maxLength={RESULT_FEEDBACK_MAX_EMAIL}
                    value={email}
                    aria-invalid={emailInvalid || undefined}
                    aria-describedby={emailInvalid ? `${id}-ee` : email.trim() ? undefined : `${id}-er`}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setEmailInvalid(false);
                    }}
                  />
                  {emailInvalid && (
                    <p className="result-feedback-toast__error" id={`${id}-ee`} data-testid="result-feedback-email-invalid">
                      {t('emailInvalid')}
                    </p>
                  )}
                </>
              )}
              {/* Voluntary email reminder: text + icon (not colour only), announced politely, never blocks Send. */}
              <div aria-live="polite">
                {comment.trim() !== '' && !email.trim() && (
                  <p className="email-reminder" id={`${id}-er`} data-testid="result-feedback-email-reminder">
                    <span className="email-reminder__icon" aria-hidden="true">!</span>
                    {tUi('feedback.emailReminder', uiLang)}
                  </p>
                )}
              </div>
              <label className="result-feedback-toast__check">
                <input
                  type="checkbox"
                  data-testid="result-feedback-tech"
                  checked={withTech}
                  disabled={status === 'sending'}
                  aria-describedby={`${id}-th`}
                  onChange={(e) => setWithTech(e.target.checked)}
                />
                {t('includeTech')}
              </label>
              <p className="result-feedback-toast__hint" id={`${id}-th`}>{t('techHint')}</p>
              {technical && (
                <div className="result-feedback-toast__tech" data-testid="result-feedback-tech-preview">
                  <label className="result-feedback-toast__label" htmlFor={`${id}-w`}>{t('workArea')}</label>
                  <select
                    id={`${id}-w`}
                    data-testid="result-feedback-workarea"
                    value={workArea}
                    disabled={status === 'sending'}
                    onChange={(e) => setWorkArea(e.target.value as ResultFeedbackWorkArea)}
                  >
                    {RESULT_FEEDBACK_WORK_AREAS.map((w) => (
                      <option key={w} value={w}>{t(`area.${w}`)}</option>
                    ))}
                  </select>
                  <p className="result-feedback-toast__label">{t('techPreview')}</p>
                  <dl>
                    <dt>{t('techVersion')}</dt>
                    <dd>{technical.version}</dd>
                    <dt>{t('techPlatform')}</dt>
                    <dd>{platformLabel}</dd>
                    <dt>{t('workArea')}</dt>
                    <dd>{t(`area.${workArea}`)}</dd>
                  </dl>
                </div>
              )}
              <p className="result-feedback-toast__hint">{t('privacy')}</p>
              {status === 'error' && (
                <p className="result-feedback-toast__error" data-testid="result-feedback-error">{t('error')}</p>
              )}
              <div className="result-feedback-toast__actions">
                <button
                  type="button"
                  className="result-feedback-toast__send"
                  data-testid="result-feedback-send"
                  aria-disabled={status === 'sending'}
                  onClick={() => void send()}
                >
                  {status === 'sending' ? t('sending') : t('send')}
                </button>
              </div>
            </div>
          )}
          <button
            type="button"
            className="result-feedback-toast__never"
            data-testid="result-feedback-never"
            onClick={neverAgain}
          >
            {t('dontAsk')}
          </button>
        </>
      )}
    </aside>
  );
};
