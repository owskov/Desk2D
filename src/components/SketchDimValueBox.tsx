import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Value box that sits in a sketch dimension's text (SKETCHDIM): type a number, variable or formula, Enter applies,
 * Esc cancels (while placing: goes back to picking). Used while placing a new dimension and when a placed one is double-clicked.
 */
export interface SketchDimValueBoxProps {
  /** Screen position (canvas-local px) of the dimension text centre. */
  x: number;
  y: number;
  /** Canvas size, to keep the box inside the drawing area. */
  width: number;
  height: number;
  /** Screen point of the dimensioned edge: the hint and error grow away from it, so the edge stays visible. */
  awayFrom?: { x: number; y: number } | null;
  initialValue: string;
  label: string;
  hint: string;
  error?: string | null;
  ariaLabel: string;
  /** `edited` is false when the user pressed Enter without changing the shown value. */
  onSubmit: (value: string, edited: boolean) => void;
  onCancel: () => void;
  /** Screen rectangle the box must not cover (the dimension or rule in the way, outlined in red). */
  avoid?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** Optional button under the error (e.g. "Add as driven" on a conflict). */
  action?: { label: string; onClick: () => void };
  testId?: string;
}

const BOX_W = 260;
const BOX_H = 64;

export const SketchDimValueBox: React.FC<SketchDimValueBoxProps> = ({
  x,
  y,
  width,
  height,
  awayFrom,
  initialValue,
  label,
  hint,
  error,
  ariaLabel,
  onSubmit,
  onCancel,
  action,
  avoid,
  testId = 'sketch-dim-value-box',
}) => {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  // Real height (a long error message adds lines), so the whole box always stays inside the canvas.
  const [boxH, setBoxH] = useState(BOX_H);
  useLayoutEffect(() => {
    const h = boxRef.current?.offsetHeight;
    if (h && h !== boxH) setBoxH(h);
  });
  useEffect(() => {
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, []);
  const left = Math.min(Math.max(4, x - BOX_W / 2), Math.max(4, width - BOX_W - 4));
  // The input row sits on the dimension text; the rest of the box opens on the side away from the edge.
  // Prefer opening away from the edge; flip when that side has no room, and clamp so nothing is cut off.
  const roomAbove = y + 14 - 4;
  const roomBelow = height - (y - 14) - 4;
  const wantUp = Boolean(awayFrom && awayFrom.y > y);
  const upward = wantUp ? roomAbove >= boxH || roomAbove >= roomBelow : roomBelow < boxH && roomAbove > roomBelow;
  const rawTop = upward ? y + 14 - boxH : y - 14;
  let top = Math.min(Math.max(4, rawTop), Math.max(4, height - boxH - 4));
  let boxLeft = left;
  // A conflict outlines the dimension or rule in the way in red: move the box beside it so it stays visible.
  if (avoid) {
    const pad = 10;
    const covers = (l: number, t: number) =>
      l < avoid.maxX + pad && l + BOX_W > avoid.minX - pad && t < avoid.maxY + pad && t + boxH > avoid.minY - pad;
    if (covers(boxLeft, top)) {
      const fitsX = (l: number) => l >= 4 && l + BOX_W <= width - 4;
      const fitsY = (t: number) => t >= 4 && t + boxH <= height - 4;
      const options: Array<[number, number]> = [
        [avoid.maxX + pad, top],
        [avoid.minX - pad - BOX_W, top],
        [boxLeft, avoid.maxY + pad],
        [boxLeft, avoid.minY - pad - boxH],
      ];
      const free = options.find(([l, t]) => fitsX(l) && fitsY(t) && !covers(l, t));
      if (free) [boxLeft, top] = free;
    }
  }
  return (
    <div
      className="constraint-inline-popover sketch-dim-box"
      data-testid={testId}
      ref={boxRef}
      style={upward
        ? { left: boxLeft, top, width: BOX_W, display: 'flex', flexDirection: 'column-reverse' }
        : { left: boxLeft, top, width: BOX_W }}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseMove={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="constraint-inline-row">
        <span className="constraint-inline-kind">{label}</span>
        <input
          ref={inputRef}
          className="constraint-inline-input sketch-dim-input"
          data-testid={`${testId}-input`}
          aria-label={ariaLabel}
          aria-invalid={error ? true : undefined}
          value={value}
          style={error ? { borderColor: '#f87171' } : undefined}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              onSubmit(value.trim(), value.trim() !== initialValue.trim());
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            } else {
              // Typing belongs to this box, not to the command line or canvas shortcuts.
              e.stopPropagation();
            }
          }}
        />
      </div>
      <div className="sketch-dim-hint">{hint}</div>
      {error && (
        <div className="sketch-dim-error" role="alert" data-testid={`${testId}-error`}>
          {error}
        </div>
      )}
      {action && (
        <div className="sketch-dim-actions">
          <button
            type="button"
            className="mini-btn sketch-dim-action"
            data-testid={`${testId}-action`}
            onClick={(e) => {
              e.stopPropagation();
              action.onClick();
            }}
          >
            {action.label}
          </button>
        </div>
      )}
    </div>
  );
};
