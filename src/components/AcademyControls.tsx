import React, { useRef } from 'react';
import {
  ACADEMY_PANEL_MIN_WIDTH,
  academyPanelMaxWidth,
  academyWidthFromKey,
  clampAcademyPanelWidth,
  trBi,
  type AcademyView,
  type AppLanguage,
} from '@core/index';

/** Mouse presses on these controls keep the keyboard where it was (the command line or the drawing). */
/** A mouse click on a panel control leaves the keyboard where it was (the command line or the drawing). */
export const keepFocus = (e: React.MouseEvent) => e.preventDefault();

export interface AcademyViewPickerProps {
  view: AcademyView;
  uiLang: AppLanguage;
  onChange: (view: AcademyView) => void;
}

/** The three ways the Academy panel shows itself, inside the open panel (F-061). */
export const AcademyViewPicker: React.FC<AcademyViewPickerProps> = ({ view, uiLang, onChange }) => {
  const L = (en: string, da: string) => trBi(en, da, uiLang);
  const options: ReadonlyArray<{ id: AcademyView; label: string; hint: string }> = [
    {
      id: 'dynamic',
      label: L('Pop out by itself', 'Pop ud af sig selv'),
      hint: L(
        'Standard. Opens by itself when a command has a film, and folds to a slim strip when it has none.',
        'Standard. Åbner af sig selv, når en kommando har en film, og folder sammen til en smal strimmel, når den ikke har.',
      ),
    },
    {
      id: 'always',
      label: L('Always', 'Altid'),
      hint: L('The panel stays open.', 'Panelet forbliver åbent.'),
    },
    {
      id: 'manual',
      label: L('Manually', 'Manuelt'),
      hint: L('The panel stays folded until you click the strip.', 'Panelet forbliver foldet sammen, til du klikker på strimlen.'),
    },
  ];
  const labelId = 'academy-view-label';
  return (
    <div className="academy-view" role="group" aria-labelledby={labelId} data-testid="academy-view">
      <span id={labelId} className="academy-view-label">
        {L('Show the panel:', 'Vis panelet:')}
      </span>
      <div className="academy-view-options">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            className={`academy-view-btn${view === o.id ? ' is-on' : ''}`}
            data-testid={`academy-view-${o.id}`}
            aria-pressed={view === o.id}
            title={o.hint}
            onMouseDown={keepFocus}
            onClick={() => {
              if (view !== o.id) onChange(o.id);
            }}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
};

export interface AcademyResizeHandleProps {
  /** The panel's width now, for assistive technology. */
  valueNow: number;
  /** Measures the panel's current width in px when a drag or key press starts. */
  getWidth: () => number;
  uiLang: AppLanguage;
  /** `commit` is false while the mouse is still dragging and true when the width should be saved. */
  onResize: (width: number, commit: boolean) => void;
}

/**
 * The grip on the panel's left edge: drag it with the mouse, or focus it with Tab and use ← (wider), → (narrower),
 * Shift for big steps, Home and End for the limits. The canvas keeps every point of the drawing where it is.
 */
export const AcademyResizeHandle: React.FC<AcademyResizeHandleProps> = ({ valueNow, getWidth, uiLang, onResize }) => {
  const L = (en: string, da: string) => trBi(en, da, uiLang);
  const drag = useRef<{ id: number; startX: number; startWidth: number; last: number } | null>(null);
  const viewport = () => (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startWidth = getWidth();
    drag.current = { id: e.pointerId, startX: e.clientX, startWidth, last: startWidth };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic events in tests have no capturable pointer.
    }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    // Moving the left edge to the left makes the panel wider.
    const next = clampAcademyPanelWidth(d.startWidth + (d.startX - e.clientX), viewport());
    if (next === d.last) return;
    d.last = next;
    onResize(next, false);
  };
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Already released
    }
    onResize(d.last, true);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const next = academyWidthFromKey(e.key, e.shiftKey, getWidth(), viewport());
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    onResize(next, true);
  };
  return (
    <div
      className="academy-resize"
      data-testid="academy-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={L('Panel width', 'Panelets bredde')}
      aria-valuemin={ACADEMY_PANEL_MIN_WIDTH}
      aria-valuemax={academyPanelMaxWidth(viewport())}
      aria-valuenow={Math.round(valueNow)}
      tabIndex={0}
      title={L(
        'Drag to change the width. With the keyboard: ← wider, → narrower.',
        'Træk for at ændre bredden. Med tastaturet: ← bredere, → smallere.',
      )}
      onMouseDown={keepFocus}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={onKeyDown}
    />
  );
};

export interface AcademyWidthButtonsProps {
  getWidth: () => number;
  uiLang: AppLanguage;
  onResize: (width: number, commit: boolean) => void;
}

/** Narrower and wider by click, for anyone who cannot drag (WCAG 2.5.7). */
export const AcademyWidthButtons: React.FC<AcademyWidthButtonsProps> = ({ getWidth, uiLang, onResize }) => {
  const L = (en: string, da: string) => trBi(en, da, uiLang);
  const step = (key: 'ArrowLeft' | 'ArrowRight') => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const next = academyWidthFromKey(key, true, getWidth(), vw);
    if (next !== null) onResize(next, true);
  };
  return (
    <div className="academy-width" role="group" aria-label={L('Panel width', 'Panelets bredde')}>
      <span className="academy-view-label" aria-hidden="true">
        {L('Width:', 'Bredde:')}
      </span>
      <button
        type="button"
        className="academy-view-btn academy-width-btn"
        data-testid="academy-narrower"
        aria-label={L('Narrower panel', 'Smallere panel')}
        title={L('Narrower panel', 'Smallere panel')}
        onMouseDown={keepFocus}
        onClick={() => step('ArrowRight')}
      >
        −
      </button>
      <button
        type="button"
        className="academy-view-btn academy-width-btn"
        data-testid="academy-wider"
        aria-label={L('Wider panel', 'Bredere panel')}
        title={L('Wider panel', 'Bredere panel')}
        onMouseDown={keepFocus}
        onClick={() => step('ArrowLeft')}
      >
        +
      </button>
    </div>
  );
};
