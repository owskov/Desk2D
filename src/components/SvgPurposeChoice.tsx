import React, { useEffect, useState } from 'react';
import type { AppLanguage } from '@core/index';
import { trFmt } from '@core/i18n';
import {
  readSvgPurpose,
  readSvgTextToLines,
  svgCutDashedText,
  svgCutLeftOutText,
  svgCutNothingText,
  type SvgFileOptions,
  type SvgPurpose,
} from '@export/index';
import { useUiI18n } from './UiLanguageContext';

/**
 * Text in the file for a cutter (see `svgCutSummary`): `lines` can become lines in the file, `kept` stays text. `left`
 * is what that file leaves out as not for cutting, `dashed` the dashed or centre lines it keeps and cuts solid, and
 * `nothingLeft` that nothing would be left to cut.
 */
export interface SvgTextCount {
  lines: number;
  kept: number;
  left?: { dimensions: number; helperLines: number; helperTexts: number };
  dashed?: number;
  nothingLeft?: boolean;
}

/** Export is offered for a cutter only when something is left to cut; For viewing and Cancel stay available. */
export function svgCutBlocked(purpose: SvgPurpose, text: SvgTextCount): boolean {
  return purpose === 'cut' && Boolean(text.nothingLeft);
}

export interface SvgPurposeChoiceProps {
  purpose: SvgPurpose;
  textToLines: boolean;
  text: SvgTextCount;
  uiLang: AppLanguage;
  onPurpose: (purpose: SvgPurpose) => void;
  onTextToLines: (on: boolean) => void;
}

/**
 * What the SVG is for (svg-folie-uden-ark-01): viewing as before, or a cutter or plotter. For a cutter the text is named
 * before the export, because a cutter does not cut it as letters, and one click turns it into lines in the file.
 */
export const SvgPurposeChoice: React.FC<SvgPurposeChoiceProps> = ({ purpose, textToLines, text, uiLang, onPurpose, onTextToLines }) => {
  const { tr } = useUiI18n();
  const options: ReadonlyArray<{ id: SvgPurpose; title: string; desc: string }> = [
    { id: 'view', title: tr('For viewing'), desc: tr('White page and a margin, as on screen.') },
    { id: 'cut', title: tr('For a cutter or plotter'), desc: tr('No page or margin, true size, solid lines.') },
  ];
  const hasText = text.lines + text.kept > 0;
  const stays = textToLines ? text.kept : text.lines + text.kept;
  const leftOut = purpose === 'cut' ? svgCutLeftOutText(text.left, uiLang) : null;
  const dashed = purpose === 'cut' ? svgCutDashedText(text.dashed ?? 0, uiLang) : null;
  return (
    <div data-testid="svg-purpose" style={{ marginTop: 10 }}>
      <div className="file-format-grid" role="radiogroup" aria-label={tr('What is the SVG for?')}>
        {options.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={purpose === opt.id}
            data-testid={`svg-purpose-${opt.id}`}
            className={`file-format-card ${purpose === opt.id ? 'active' : ''}`}
            onClick={() => onPurpose(opt.id)}
          >
            <span>{opt.title}</span>
            <small>{opt.desc}</small>
          </button>
        ))}
      </div>
      {purpose === 'cut' && text.nothingLeft && (
        <div className="file-action-notice stacked" role="alert" data-testid="svg-cut-nothing" style={{ marginTop: 10 }}>
          {svgCutNothingText(uiLang)}
        </div>
      )}
      {(leftOut || dashed) && (
        <div className="file-action-notice stacked" role="status" data-testid="svg-cut-left-out" style={{ marginTop: 10 }}>
          {leftOut && <div data-testid="svg-cut-left-out-count">{leftOut}</div>}
          {dashed && <div data-testid="svg-cut-dashed">{dashed}</div>}
        </div>
      )}
      {purpose === 'cut' && hasText && (
        <div className="file-action-notice stacked" role="status" data-testid="svg-cut-text" style={{ marginTop: 10 }}>
          <div>{tr('The drawing has text. A cutter does not cut text as letters.')}</div>
          {text.lines > 0 && (
            <label className="check-row">
              <input
                type="checkbox"
                data-testid="svg-text-to-lines"
                checked={textToLines}
                onChange={(e) => onTextToLines(e.target.checked)}
              />
              <span>{tr('Turn the text into lines in the file. The letters become single lines, like Text to Lines. The drawing does not change.')}</span>
            </label>
          )}
          {stays > 0 && (
            <div data-testid="svg-cut-text-stays">
              {stays === 1
                ? tr('1 text object stays text in the file.')
                : trFmt('{v0} text objects stay text in the file.', { v0: stays }, uiLang)}
              {textToLines && text.kept > 0 ? ' ' + tr('Dimensions, blocks and characters without a single-line letter are not turned into lines.') : ''}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/** The purpose and text choice remembered from the last SVG. */
export function useRememberedSvgChoice(open: boolean): [SvgFileOptions & { purpose: SvgPurpose; textToLines: boolean }, (next: Partial<SvgFileOptions>) => void] {
  const [choice, setChoice] = useState(() => ({ purpose: readSvgPurpose(), textToLines: readSvgTextToLines() }));
  useEffect(() => {
    if (open) setChoice({ purpose: readSvgPurpose(), textToLines: readSvgTextToLines() });
  }, [open]);
  return [choice, (next) => setChoice((c) => ({ ...c, ...next }))];
}

export interface SvgExportDialogProps {
  open: boolean;
  text: SvgTextCount;
  uiLang: AppLanguage;
  onClose: () => void;
  onConfirm: (options: { purpose: SvgPurpose; textToLines: boolean }) => void;
}

/** Export SVG (Ribbon, File menu, typed SVGOUT): the purpose, then the file. Enter exports, Esc cancels. */
export const SvgExportDialog: React.FC<SvgExportDialogProps> = ({ open, text, uiLang, onClose, onConfirm }) => {
  const { tr } = useUiI18n();
  const [choice, setChoice] = useRememberedSvgChoice(open);
  const confirmRef = React.useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => confirmRef.current?.focus(), 10);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-file-action"
        data-testid="svg-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr('Export SVG')}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3>{tr('Export SVG (SVGOUT)')}</h3>
          <button type="button" className="dock-close" onClick={onClose} aria-label={tr('Close dialog')}>
            ×
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (svgCutBlocked(choice.purpose, text)) return;
            onConfirm(choice);
          }}
        >
          <div className="modal-body">
            <SvgPurposeChoice
              purpose={choice.purpose}
              textToLines={choice.textToLines}
              text={text}
              uiLang={uiLang}
              onPurpose={(purpose) => setChoice({ purpose })}
              onTextToLines={(textToLines) => setChoice({ textToLines })}
            />
          </div>
          <div className="modal-footer">
            <span />
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>
                {tr('Cancel')}
              </button>
              <button
                type="submit"
                ref={confirmRef}
                className="btn-primary"
                data-testid="svg-export-confirm"
                disabled={svgCutBlocked(choice.purpose, text)}
              >
                {tr('Export SVG')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
