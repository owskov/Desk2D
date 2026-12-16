import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  closeContextFeedback,
  getContextFeedbackRequest,
  openContextFeedback,
  setContextFeedbackKeyHandler,
  subscribeContextFeedback,
} from './contextFeedbackStore';
import { interceptFeedbackDismiss } from './feedbackDismissGuard';
import { FeedbackDialog, FeedbackDialogProps } from './FeedbackDialog';
import { useUiI18n } from './UiLanguageContext';

export interface ContextFeedbackButtonProps {
  /** Stable id for diagnostics, e.g. "splitParts" or "batch:ai-to-laser". */
  toolId: string;
  /** The tool's name as shown in the tool itself (current UI language) — used for the button's label/tooltip. */
  toolLabel: string;
  da?: boolean;
  /** Set when the tool works on a file loaded inside it rather than the drawing open in Desk2D (file name only). */
  workingFileName?: string | null;
}

/**
 * Tool names in the feedback dialog's language (English today). The dialog heading, the report title and the
 * diagnostics use these, so a Danish UI still gives "Feedback on Split Parts" inside the English dialog. When the
 * feedback dialog is translated, translate these together with it. Unknown ids fall back to the tool's own label.
 */
const FEEDBACK_DIALOG_TOOL_LABELS: Readonly<Record<string, string>> = {
  nesting: 'Nesting Studio',
  splitParts: 'Split Parts',
  compare: 'DWG Compare',
  'batch:ai-to-laser': 'AI → Laser Studio',
  'batch:laser-clean': 'DXF Laser Cleanup',
  'batch:engrave': 'Engrave File Name / Text',
};

export function feedbackDialogToolLabel(toolId: string, fallback: string): string {
  return FEEDBACK_DIALOG_TOOL_LABELS[toolId] ?? fallback;
}

/**
 * Small "⚑ Feedback" button for a tool dialog's header. Opens the feedback dialog on top of the tool,
 * pre-filled with which tool the user is in; the tool and its work stay open underneath.
 */
export const ContextFeedbackButton: React.FC<ContextFeedbackButtonProps> = ({ toolId, toolLabel, da = false, workingFileName = null }) => {
  const { tr } = useUiI18n();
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
      onClick={(e) =>
        openContextFeedback({ toolId, toolLabel: feedbackDialogToolLabel(toolId, toolLabel) }, e.currentTarget, { workingFileName })
      }
    >
      <span aria-hidden="true">⚑</span> {tr("Feedback")}
    </button>
  );
};

type HostProps = Omit<FeedbackDialogProps, 'context' | 'onClose' | 'initialMode' | 'initialDescription'>;

const FOCUSABLE =
  'a[href], input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** Focusable, rendered and not inside an `inert` subtree (the form is inert while "Discard?" is showing). */
const usableFocusables = (card: HTMLElement) =>
  Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null && !el.closest('[inert]'));

/** Esc / backdrop: close straight away, or ask "Discard your feedback?" first when something was typed. */
const dismissContextFeedback = () => {
  if (!interceptFeedbackDismiss()) closeContextFeedback();
};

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
        dismissContextFeedback();
        return;
      }
      if (e.key !== 'Tab' || !card) return;
      const items = usableFocusables(card);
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
    // Keep focus inside for the overlay's whole lifetime: a tool underneath may move focus later (e.g. Nesting
    // focuses its first Qty cell when an async import finishes), and typing must never edit the covered tool.
    let lastInside: HTMLElement | null = null;
    const onFocusIn = (ev: FocusEvent) => {
      const card = cardRef.current;
      const target = ev.target as HTMLElement | null;
      if (!card || !target) return;
      if (card.contains(target)) {
        lastInside = target;
        return;
      }
      // The remembered control may since be disabled (Send while sending) or hidden: then fall back.
      const usable = (el: HTMLElement | null): el is HTMLElement =>
        Boolean(el && card.contains(el) && !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length > 0);
      const textarea = card.querySelector<HTMLElement>('textarea');
      const back = usable(lastInside) ? lastInside : usable(textarea) ? textarea : usableFocusables(card)[0] ?? card;
      back.focus();
      if (!card.contains(document.activeElement)) card.focus();
    };
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('focusin', onFocusIn, true);
      setContextFeedbackKeyHandler(null);
    };
  }, [request]);

  if (!request) return null;
  const { context } = request;

  const swallow = (e: React.SyntheticEvent) => e.stopPropagation();
  const blockDrop = (e: React.DragEvent) => {
    // A file dragged outside the attachment box must not show the app's "drop to open" overlay, be opened as a
    // drawing or be added to the tool below. Other drags (e.g. moving selected text in the description) keep
    // their normal behaviour and only stay inside the overlay.
    e.stopPropagation();
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'none';
  };

  return (
    <div
      className="modal-backdrop ctx-feedback-backdrop"
      data-testid="ctx-feedback-overlay"
      data-feedback-tool={context.toolId}
      onMouseDown={(e) => {
        e.stopPropagation();
        // A click on the backdrop itself behaves like the normal Feedback dialog (with the discard guard).
        // preventDefault keeps the browser from moving focus to <body> (off "Keep editing" / the opener).
        if (e.target === e.currentTarget && e.button === 0) {
          e.preventDefault();
          dismissContextFeedback();
        }
      }}
      onClick={swallow}
      onDragEnter={blockDrop}
      onDragOver={blockDrop}
      onDragLeave={swallow}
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
        <FeedbackDialog
          key={request.seq}
          {...props}
          context={context}
          toolWorkingFileName={request.workingFileName ?? null}
          onClose={closeContextFeedback}
        />
      </div>
    </div>
  );
};
