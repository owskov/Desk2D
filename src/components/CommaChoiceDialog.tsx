import React, { useEffect, useRef } from 'react';
import { formatUi, type TypedCommaMode } from '@core/index';
import { DECIMAL_POINT_EXAMPLE, prefersDecimalCommaLanguage } from '../libs/core/commandComma';
import { useUiI18n } from './UiLanguageContext';

export interface CommaChoiceRequest {
  /** The typed text, e.g. "12,5". */
  raw: string;
  /** True when the step also accepts a real point (e.g. CIRCLE radius), false when only one number is valid. */
  acceptsPoint?: boolean;
}

interface CommaChoiceDialogProps {
  request: CommaChoiceRequest | null;
  onChoose: (mode: TypedCommaMode) => void;
  /** Esc / ✕: back to the command line with the text kept. */
  onCancel: () => void;
}

/**
 * Asked once (#252), the first time a number with one comma is typed where Desk2D waits for one number:
 * is 12,5 the point x=12, y=5 or the number 12.5? The choice is remembered and can be changed in Settings.
 */
export const CommaChoiceDialog: React.FC<CommaChoiceDialogProps> = ({ request, onChoose, onCancel }) => {
  const { lang, tr } = useUiI18n();
  const firstRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const decimalFirst = prefersDecimalCommaLanguage(lang);

  useEffect(() => {
    if (request) firstRef.current?.focus();
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        // Keep Tab inside the question: the two choices and the close button.
        const items = Array.from(cardRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
        if (!items.length) return;
        e.preventDefault();
        e.stopPropagation();
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = at < 0 ? 0 : (at + (e.shiftKey ? items.length - 1 : 1)) % items.length;
        items[next].focus();
        return;
      }
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [request, onCancel]);

  if (!request) return null;
  const raw = request.raw.trim();
  const [xs, ys] = raw.split(',');
  const dot = raw.replace(',', '.');
  const vars = { raw, x: String(Number(xs)), y: String(Number(ys)), dot: String(Number(dot)), example: DECIMAL_POINT_EXAMPLE };
  const f = (s: string) => formatUi(tr(s), vars);

  return (
    <div className="modal-backdrop" role="presentation">
      <div
        ref={cardRef}
        className="modal-card comma-choice-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="comma-choice-title"
        aria-describedby="comma-choice-message comma-choice-remembered"
        data-testid="comma-choice-dialog"
      >
        <div className="modal-header">
          <h3 id="comma-choice-title">{f('Is {raw} a point or a number?')}</h3>
          <button type="button" className="dock-close-btn" onClick={onCancel} aria-label={tr('Close')} title={tr('Close (Esc)')}>
            ×
          </button>
        </div>
        <div className="modal-body comma-choice-body">
          <p id="comma-choice-message" className="comma-choice-message">
            {tr('Desk2D is waiting for one number here. A comma can separate x and y, or be the decimal mark.')}
          </p>
          {/* Said before the choice, not after it (komma-dialog-tydelig): the answer is kept, so it is asked only once. */}
          <p id="comma-choice-remembered" className="comma-choice-remembered" data-testid="comma-choice-remembered">
            {tr('Desk2D remembers your choice, so you answer only once. You can change it later in Settings under Comma on the command line.')}
          </p>
          <div className="comma-choice-options">
            {(() => {
              const decimalBtn = (
                <button
                  key="decimal"
                  ref={decimalFirst ? firstRef : undefined}
                  type="button"
                  className={`comma-choice-option${decimalFirst ? ' comma-choice-option-default' : ''}`}
                  data-testid="comma-choice-decimal"
                  onClick={() => onChoose('decimal')}
                >
                  <strong>{tr('Decimal mark (12,5)')}</strong>
                  <span>{f('{raw} becomes the number {dot}.')}</span>
                  {/* The point notation on its own line, so it is seen at a glance and not read inside a sentence. */}
                  <span className="comma-choice-example">
                    <span>{tr('A point is typed as:')}</span>
                    <code data-testid="comma-choice-point-example">{DECIMAL_POINT_EXAMPLE}</code>
                    <span>{tr('semicolon (;) between x and y')}</span>
                  </span>
                </button>
              );
              const separatorBtn = (
                <button
                  key="separator"
                  ref={!decimalFirst ? firstRef : undefined}
                  type="button"
                  className={`comma-choice-option${!decimalFirst ? ' comma-choice-option-default' : ''}`}
                  data-testid="comma-choice-separator"
                  onClick={() => onChoose('separator')}
                >
                  <strong>{tr('Separates x and y (as in most CAD programs)')}</strong>
                  <span>
                    {request.acceptsPoint
                      ? f('{raw} becomes the point x={x}, y={y}. Type {dot} for the number.')
                      : f('A comma is used for coordinates (x,y). Here one number is needed — type {dot}.')}
                  </span>
                </button>
              );
              return decimalFirst ? [decimalBtn, separatorBtn] : [separatorBtn, decimalBtn];
            })()}
          </div>
          <p className="prop-hint comma-choice-note">
            {tr('Esc goes back to the command line.')}
          </p>
        </div>
      </div>
    </div>
  );
};
