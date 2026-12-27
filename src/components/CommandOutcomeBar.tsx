import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Point2D } from '@geom/index';
import type { AppLanguage, CadEntity } from '@core/index';
import { useUiI18n } from './UiLanguageContext';
import { trFmt, trUi } from '@core/i18n';
import { commandOutcomeDetail } from '@core/commandDisplay';
import { roomTagSummary } from '@core/roomTagMessages';
import { commandOutcomeText } from '@core/commandOutcomeText';
import { computeOutcomeBarBottom, outcomeAutoDismissDelayMs } from '@core/commandOutcomePolicy';
import { MOUSE_FOCUS_ATTR } from '../libs/ui/mouseFocus';

export interface CommandOutcomeAction {
  label: string;
  /** Optional dynamic translator so an open outcome button follows live UI language switches. */
  labelForLang?: (lang: AppLanguage) => string;
  onClick: () => void;
  tone?: 'primary' | 'default';
  testId?: string;
}

export interface CommandOutcomeBanner {
  audit?: import('../libs/laser/auditCutPaths').AuditResult;
  auditEntities?: readonly CadEntity[];
  id: number;
  cmd: string;
  summary: string;
  /** Optional dynamic translator so an open outcome summary follows live UI language switches. */
  summaryForLang?: (lang: AppLanguage) => string;
  tone: 'success' | 'info' | 'warn';
  scopeLabel?: string;
  zero?: boolean;
  /** Bounds of affected geometry for 1-click "Zoom / Show" (omitted for non-spatial ops like PURGE). */
  bounds?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** World entities removed during the operation (drawn as dashed ghost during flash). */
  removedEntities?: readonly CadEntity[];
  /** Entity IDs created or modified (highlighted during flash). */
  changedIds?: readonly string[];
  /** Specific world points (e.g. unjoined gap endpoints) to mark on canvas. */
  gapPoints?: readonly Point2D[];
  /** Undo stack depth captured right after commit so 1-click Undo only fires while this op is top-of-stack. */
  undoDepth?: number;
  /** Tab ID this outcome belongs to (guards against tab switches). */
  tabId?: string;
  /** Optional expandable detail items (e.g. names of purged layers/blocks). */
  details?: readonly string[];
  /** Optional extra action button (e.g. "Run on whole drawing"). */
  extraAction?: CommandOutcomeAction;
  /** Optional list of extra action buttons (e.g. up to 3 CLI suggestions or SMARTDIM follow-ups). */
  extraActions?: readonly CommandOutcomeAction[];
  /** Hide the monospace command-name pill when the summary already speaks for itself (e.g. unknown CLI command). */
  hideCmdBadge?: boolean;
  /** A still-visible dimension layer notice is refreshed when the next dimension is placed. */
  dimLayerNotice?: boolean;
  /** Persistent warnings stay visible until dismissed; normal results auto-hide after 8 s. */
  persistent?: boolean;
}

interface CommandOutcomeBarProps {
  outcome: CommandOutcomeBanner | null;
  canUndoTop: boolean;
  uiLang?: AppLanguage;
  onZoom?: () => void;
  onUndo?: () => void;
  onDismiss: () => void;
}

/** A summary that is also a history line ("LASERCLEAN: …") would show the command name twice. */
function withoutCmdPrefix(text: string, cmd: string): string {
  if (!text.startsWith(cmd)) return text;
  const m = /^\s?[:：]\s*/.exec(text.slice(cmd.length)); // "CMD: ", French "CMD : ", Chinese "CMD："
  return m ? text.slice(cmd.length + m[0].length) : text;
}

/** The bar's own icon already shows ⚠ for a warning: the summary must not repeat it ("⚠ … ⚠ Left in the drawing"). */
export function withoutRepeatedWarnSign(text: string, tone: CommandOutcomeBanner['tone']): string {
  return tone === 'warn' ? text.replace(/\s*⚠\uFE0F?\s*/g, ' ').trim() : text;
}

/**
 * Compact, non-focus-stealing feedback strip anchored above the Command Line.
 * Replaces silent "black box" execution for OVERKILL, PURGE, JOIN, FLATTEN, BURST, AUDIT, etc.
 */
export const CommandOutcomeBar: React.FC<CommandOutcomeBarProps> = ({
  outcome,
  canUndoTop,
  uiLang = 'en',
  onZoom,
  onUndo,
  onDismiss,
}) => {
  const { tr, lang: contextLang } = useUiI18n();
  // The summary comes from the command engine in English. Show it in the UI language.
  const lang = uiLang !== 'en' ? uiLang : contextLang;
  const detailsId = useId();
  const barRef = useRef<HTMLDivElement>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const [hovered, setHovered] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [placement, setPlacement] = useState<{ bottom: number; maxDetailsHeight: number }>({
    bottom: 12,
    maxDetailsHeight: 96,
  });

  useEffect(() => {
    setShowDetails(false);
    setHovered(false);
    setKeyboardFocused(false);
  }, [outcome?.id]);

  // mtext-lagfarve-01 (K6): the text follows a language switch. A button that cannot (no `labelForLang`) would keep
  // the old language, so its bar closes instead: a button never says anything else than what it does.
  const shownLang = useRef<{ id: number; lang: AppLanguage } | null>(null);
  useEffect(() => {
    if (!outcome) {
      shownLang.current = null;
      return;
    }
    const was = shownLang.current;
    shownLang.current = { id: outcome.id, lang };
    if (was?.id === outcome.id && was.lang !== lang && outcome.extraAction && !outcome.extraAction.labelForLang) {
      onDismissRef.current();
    }
  }, [outcome, lang]);

  // If the details panel unmounts while the pointer was over it (not over a button), browsers may not fire mouseleave.
  useEffect(() => {
    if (!showDetails && hovered && !barRef.current?.matches(':hover')) {
      setHovered(false);
    }
  }, [showDetails, hovered]);

  const dismissDelayMs = outcomeAutoDismissDelayMs({
    hasOutcome: Boolean(outcome),
    persistent: outcome?.persistent,
    zero: outcome?.zero,
    showDetails,
    hovered,
    keyboardFocused,
  });

  useEffect(() => {
    if (dismissDelayMs === null) return;
    const timer = window.setTimeout(() => onDismissRef.current(), dismissDelayMs);
    return () => window.clearTimeout(timer);
  }, [outcome?.id, dismissDelayMs]);

  // Keep the outcome bar (and its open details list) clear of tall bottom notices such as the save banner.
  useLayoutEffect(() => {
    const barEl = barRef.current;
    if (!barEl || !outcome || outcome.cmd === 'BOUNDARY') return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const vp = barEl.closest('.cad-viewport')?.getBoundingClientRect();
      if (!vp) return;
      const barRect = barEl.getBoundingClientRect();
      const notices: DOMRect[] = [];
      for (const el of document.querySelectorAll('.cad-cli .cli-notices > *')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden') {
          notices.push(r);
        }
      }
      const next = computeOutcomeBarBottom({
        viewport: vp,
        barLeft: barRect.left,
        barRight: barRect.right,
        notices,
      });
      setPlacement((prev) =>
        prev.bottom === next.bottom && prev.maxDetailsHeight === next.maxDetailsHeight ? prev : next,
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    const mutations = new MutationObserver(schedule);
    const cli = document.querySelector('.cad-cli');
    if (cli) {
      mutations.observe(cli, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class', 'data-expanded', 'data-tools'],
      });
    }
    const sizes = new ResizeObserver(schedule);
    if (cli) sizes.observe(cli);
    sizes.observe(barEl);
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      mutations.disconnect();
      sizes.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [outcome?.id, outcome?.cmd, showDetails]);

  if (!outcome) return null;

  // BOUNDARY keeps accepting points. Leave the entire canvas clickable.
  if (outcome.cmd === 'BOUNDARY') {
    const guidance = uiLang === 'da'
      ? 'Kontrollér, at kanterne mødes, og klik inde i området igen.'
      : 'Check that the edges meet, then click inside the area again.';
    return (
      <div
        className={`command-outcome-bar tone-${outcome.tone}`}
        style={{ pointerEvents: 'none', width: 'max-content' }}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="command-outcome-bar"
        data-outcome-cmd={outcome.cmd}
      >
        {commandOutcomeText(outcome.cmd, outcome.summary, uiLang)}
        {outcome.zero && !outcome.gapPoints?.length && ` ${guidance}`}
      </div>
    );
  }

  const icon = outcome.tone === 'warn' ? '⚠' : outcome.audit ? 'ⓘ' : outcome.zero ? '○' : '✓';
  const allExtraActions: CommandOutcomeAction[] = [
    ...(outcome.extraAction ? [outcome.extraAction] : []),
    ...(outcome.extraActions ?? []),
  ];

  return (
    <div
      ref={barRef}
      className={`command-outcome-bar tone-${outcome.tone}${outcome.zero ? ' is-zero' : ''}${placement.bottom > 12 ? ' has-bottom-clearance' : ''}`}
      style={{
        bottom: `${placement.bottom}px`,
        ['--outcome-details-max-h' as string]: `${placement.maxDetailsHeight}px`,
      }}
      role={outcome.tone === 'warn' ? 'alert' : 'status'}
      aria-live={outcome.tone === 'warn' ? 'assertive' : 'polite'}
      aria-atomic="true"
      data-testid="command-outcome-bar"
      data-outcome-cmd={outcome.cmd}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={(e) => {
        const tgt = e.target instanceof HTMLElement ? e.target : null;
        if (tgt && !tgt.hasAttribute(MOUSE_FOCUS_ATTR) && tgt.matches(':focus-visible')) {
          setKeyboardFocused(true);
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setKeyboardFocused(false);
        }
      }}
    >
      <div className="command-outcome-main">
        <span className="command-outcome-icon" aria-hidden="true">
          {icon}
        </span>
        {!outcome.hideCmdBadge && outcome.cmd && <span className="command-outcome-cmd">{outcome.cmd}</span>}
        {outcome.scopeLabel && <span className="command-outcome-scope">{tr(outcome.scopeLabel)}</span>}
        <span className="command-outcome-summary">
          {withoutRepeatedWarnSign(withoutCmdPrefix(outcome.summaryForLang ? outcome.summaryForLang(lang) : outcome.cmd === 'ROOMTAG' ? roomTagSummary(outcome.summary, lang) : commandOutcomeText(outcome.cmd, outcome.summary, lang), outcome.cmd), outcome.tone)}
        </span>
        <div className="command-outcome-actions" role="group" aria-label={trUi("Actions", lang)}>
          {outcome.details && outcome.details.length > 0 && (
            <button
              type="button"
              className="mini-btn outcome-btn"
              aria-expanded={showDetails}
              aria-controls={detailsId}
              onClick={() => {
                setShowDetails((v) => {
                  const next = !v;
                  if (!next) setKeyboardFocused(false);
                  return next;
                });
              }}
              data-testid="outcome-details-btn"
            >
              {showDetails
                ? tr("Hide")
                : trFmt("Details ({v0})", { v0: outcome.details.length }, lang)}
            </button>
          )}
          {outcome.bounds && onZoom && (
            <button
              type="button"
              className="mini-btn outcome-btn"
              onClick={onZoom}
              data-testid="outcome-zoom-btn"
            >
              {tr("Show")}
            </button>
          )}
          {allExtraActions.map((act, idx) => (
            <button
              key={act.testId ?? `${act.label}-${idx}`}
              type="button"
              className={`mini-btn outcome-btn${act.tone === 'primary' ? ' primary-btn' : ''}`}
              onClick={act.onClick}
              data-testid={act.testId ?? (idx === 0 ? 'outcome-extra-btn' : `outcome-extra-btn-${idx}`)}
            >
              {act.labelForLang ? act.labelForLang(lang) : act.label}
            </button>
          ))}
          {!outcome.zero && outcome.undoDepth !== undefined && onUndo && (
            canUndoTop ? (
              <button
                type="button"
                className="mini-btn outcome-btn"
                onClick={onUndo}
                data-testid="outcome-undo-btn"
              >
                {tr("Undo")}
              </button>
            ) : (
              <span className="command-outcome-stale-undo">
                {tr("Use Ctrl+Z")}
              </span>
            )
          )}
          <button
            type="button"
            className="dock-close-btn outcome-close-btn"
            onClick={onDismiss}
            aria-label={tr("Dismiss")}
            data-testid="outcome-dismiss-btn"
          >
            ×
          </button>
        </div>
      </div>
      {showDetails && outcome.details && outcome.details.length > 0 && (
        <div
          id={detailsId}
          className="command-outcome-details"
          data-testid="outcome-details-list"
          tabIndex={0}
          role="region"
          aria-label={trFmt("Details ({v0})", { v0: outcome.details.length }, lang)}
          onMouseMove={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
          onPointerMove={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          {outcome.details.map((d) => commandOutcomeDetail(outcome.cmd, d, lang)).join(' · ')}
        </div>
      )}
    </div>
  );
};
