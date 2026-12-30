import React, { useEffect, useRef } from 'react';
import type { AppLanguage } from '@core/index';
import { useUiI18n } from './UiLanguageContext';
import { trFmt } from '@core/i18n';
import { dockCloseTitle } from './dockCloseTitle';

export type ToolPanelId =
  | 'preflight'
  | 'count'
  | 'find'
  | 'views'
  | 'calc'
  | 'purge'
  | 'array'
  | 'qselect'
  | 'trace'
  | 'styles'
  | 'spell';

export const TOOL_PANEL_IDS: ReadonlySet<string> = new Set<ToolPanelId>([
  'preflight',
  'count',
  'find',
  'views',
  'calc',
  'purge',
  'array',
  'qselect',
  'trace',
  'styles',
  'spell',
]);

export function isToolPanelId(id: string | null | undefined): id is ToolPanelId {
  return Boolean(id && TOOL_PANEL_IDS.has(id));
}

export interface ToolDockProps {
  id: ToolPanelId;
  /** Incremented each time a command explicitly opens or switches into this dock so focus re-enters it. */
  focusSeq?: number | string;
  title: string;
  commandBadge?: string;
  subtitle?: string;
  uiLang?: AppLanguage;
  width?: 'normal' | 'wide';
  onClose: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Shared modeless tool panel rendered inside the right workspace dock column.
 * - Uses `.cad-dock-panel` so App.tsx keeps text inputs local while allowing canvas pan/zoom/Delete/Ctrl+Z/CLI.
 * - Never renders a dark scrim or traps focus (`aria-modal` is intentionally omitted).
 * - Escape inside the panel closes it cleanly; Escape on the canvas cancels active canvas commands/selection first.
 */
export const ToolDock: React.FC<ToolDockProps> = ({
  id,
  focusSeq,
  title,
  commandBadge,
  subtitle,
  uiLang = 'en',
  width = 'normal',
  onClose,
  footer,
  children,
}) => {
  const { lang } = useUiI18n();
  const asideRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    const preferred = el.querySelector<HTMLElement>('[data-autofocus="true"], input:not([type="hidden"]):not([disabled])');
    if (preferred) {
      preferred.focus({ preventScroll: true });
      // A value kept from last time (QuickCalc remembers its entry) is selected, so typing replaces it.
      if (preferred instanceof HTMLInputElement && preferred.value && /^(text|search|)$/.test(preferred.type)) preferred.select();
    } else {
      el.focus({ preventScroll: true });
    }
  }, [id, focusSeq]);

  return (
    <aside
      ref={asideRef}
      tabIndex={-1}
      role="complementary"
      aria-label={title}
      data-tool-panel={id}
      data-testid={`tool-panel-${id}`}
      className={`cad-dock-panel right-dock tool-dock${width === 'wide' ? ' tool-dock-wide' : ''}`}
    >
      <div className="tool-dock-header">
        <div className="tool-dock-title-wrap">
          <div className="tool-dock-title-row">
            <h3 className="tool-dock-title">{title}</h3>
            {commandBadge && <span className="tool-dock-cmd-badge">{commandBadge}</span>}
          </div>
          {subtitle && <div className="tool-dock-subtitle">{subtitle}</div>}
        </div>
        <button
          type="button"
          className="dock-close tool-dock-close"
          onClick={onClose}
          title={dockCloseTitle(title, lang)}
          aria-label={trFmt("Close {v0}", { v0: title }, uiLang)}
        >
          ✕
        </button>
      </div>
      <div className="tool-dock-body">{children}</div>
      {footer && <div className="tool-dock-footer">{footer}</div>}
    </aside>
  );
};
