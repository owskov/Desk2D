import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  closeContextFeedback,
  getContextFeedbackRequest,
  openContextFeedback,
  setContextFeedbackKeyHandler,
  subscribeContextFeedback,
} from './contextFeedbackStore';
import { FeedbackDialog, FeedbackDialogProps } from './FeedbackDialog';

export interface ContextFeedbackButtonProps {
  /** Stable id for diagnostics, e.g. "splitParts" or "batch:ai-to-laser". */
  toolId: string;
  /** Visible tool name shown in the feedback dialog and report title. */
  toolLabel: string;
  da?: boolean;
}

/**
 * Small "⚑ Feedback" button for a tool dialog's header. Opens the feedback dialog on top of the tool,
 * pre-filled with which tool the user is in; the tool and its work stay open underneath.
 */
export const ContextFeedbackButton: React.FC<ContextFeedbackButtonProps> = ({ toolId, toolLabel, da = false }) => {
  const name = da ? `Feedback om ${toolLabel}` : `Feedback on ${toolLabel}`;
  return (
    <button
      type="button"
      className="ctx-feedback-btn"
      data-testid="ctx-feedback-btn"
      data-feedback-tool={toolId}
      aria-haspopup="dialog"
      aria-label={name}
      title={da ? `${name} — dit arbejde her forbliver åbent` : `${name} — your work here stays open`}
      onClick={(e) => openContextFeedback({ toolId, toolLabel }, e.currentTarget)}
    >
      <span aria-hidden="true">⚑</span> Feedback
    </button>
  );
};

type HostProps = Omit<FeedbackDialogProps, 'context' | 'onClose' | 'initialMode' | 'initialDescription'>;

const FOCUSABLE =
  'a[href], input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** Renders the stacked contextual feedback overlay (once, in App) whenever a tool's Feedback button asks for it. */
export const ContextFeedbackHost: React.FC<HostProps> = (props) => {
  const request = useSyncExternalStore(subscribeContextFeedback, getContextFeedbackRequest, () => null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!request) return;
    setContextFeedbackKeyHandler((e) => {
      const card = cardRef.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeContextFeedback();
        return;
      }
      if (e.key !== 'Tab' || !card) return;
      const items = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
      if (items.length === 0) {
        e.preventDefault();
        card.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!active || !card.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (active === first || active === card)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    });
    // The description box autofocuses; fall back to the card if a tool's focus handling ran later.
    const raf = window.requestAnimationFrame(() => {
      const card = cardRef.current;
      if (card && !card.contains(document.activeElement)) {
        (card.querySelector<HTMLElement>('textarea') ?? card).focus();
      }
    });
    return () => {
      window.cancelAnimationFrame(raf);
      setContextFeedbackKeyHandler(null);
    };
  }, [request]);

  if (!request) return null;
  const { context } = request;

  const swallow = (e: React.SyntheticEvent) => e.stopPropagation();
  const blockDrop = (e: React.DragEvent) => {
    // A file dropped outside the attachment box must not be opened as a drawing or added to the tool below.
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      className="modal-backdrop ctx-feedback-backdrop"
      data-testid="ctx-feedback-overlay"
      data-feedback-tool={context.toolId}
      onMouseDown={swallow}
      onClick={swallow}
      onDragOver={blockDrop}
      onDrop={blockDrop}
    >
      <div
        ref={cardRef}
        className="modal-card modal-feedback"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-dialog-title"
        tabIndex={-1}
      >
        <FeedbackDialog key={request.seq} {...props} context={context} onClose={closeContextFeedback} />
      </div>
    </div>
  );
};
