import React, { useEffect, useRef, useState } from 'react';
import { parsePatFile } from '@geom/index';
import { CadDocument, parseLffFont } from '@core/index';
import { useUiI18n } from './UiLanguageContext';

export type V4StudioTab = 'styles';

interface V4StudioDialogProps {
  doc: CadDocument;
  initialTab?: V4StudioTab;
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    nextSelection?: Set<string>,
    onOutcome?: (applied: boolean) => void,
  ) => void;
  onClose: () => void;
}


export const V4StudioDialog: React.FC<V4StudioDialogProps> = ({
  doc,
  initialTab = 'styles',
  onApplyDoc,
  onClose,
}) => {
  const { tr } = useUiI18n();
  const [tab, setTab] = useState<V4StudioTab>(initialTab);

  const mountedRef = useRef(true);

  const cardRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const openerWasKeyboardRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    const active = document.activeElement as HTMLElement | null;
    openerRef.current = active;
    openerWasKeyboardRef.current = Boolean(active?.matches?.(':focus-visible'));
    const card = cardRef.current;
    const getVisibleFocusable = () =>
      card
        ? Array.from(
            card.querySelectorAll<HTMLElement>(
              'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])',
            ),
          ).filter((el) => {
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
          })
        : [];
    if (card) {
      const focusable = getVisibleFocusable();
      const firstPreferred = focusable.find((el) => el.tagName !== 'BUTTON') ?? focusable[0] ?? card;
      firstPreferred.focus();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !card) return;
      const items = getVisibleFocusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    card?.addEventListener('keydown', onKeyDown);
    return () => {
      card?.removeEventListener('keydown', onKeyDown);
      const opener = openerRef.current;
      const restoreToHeaderBtn = Boolean(opener?.closest?.('.cad-header, .cad-ribbon'));
      if (opener && document.contains(opener) && (!restoreToHeaderBtn || openerWasKeyboardRef.current)) {
        opener.focus();
      }
      openerRef.current = null;
      openerWasKeyboardRef.current = false;
      mountedRef.current = false;
    };
  }, []);

  // Section Styles, .PAT & Stroke Font state
  const [patInput, setPatInput] = useState('*MYDIAG, 45-deg custom\n45, 0,0, 0,10');
  const [lffInput, setLffInput] = useState('# LetterSpacing: 2\n[0041]\n0,0;3,9;6,0\n1,3;5,3');
  const [styleMsg, setStyleMsg] = useState('');

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        ref={cardRef}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={tr("Desk2D Studio")}
        tabIndex={-1}
        style={{ width: 780, maxWidth: '94vw', maxHeight: '86vh', overflow: 'auto' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h3 style={{ margin: 0 }}>{tr("Desk2D Studio")}</h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          {(
            [
              ['styles', '.PAT & LFF Import'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`mini-btn ${tab === id ? 'accent' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'styles' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <p className="prop-hint" style={{ margin: 0 }}>
              {tr("Section styles and text stroke fonts are managed in")} <strong>{tr("Annotate › Styles &amp; CTB")}</strong> (SECTIONSTYLE / STYLE).
              This tab only imports custom .PAT hatch patterns and checks .LFF stroke fonts.
            </p>
            <label>
              {tr("Import Custom `.PAT` Hatch Pattern:")}
              <textarea rows={3} value={patInput} onChange={(e) => setPatInput(e.target.value)} style={{ width: '100%', fontFamily: 'monospace' }} />
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const parsed = parsePatFile(patInput);
                  if (parsed.length === 0) {
                    setStyleMsg('No valid *PATTERN definitions found in .PAT text.');
                    return;
                  }
                  const existingCount = doc.customHatchPatterns?.length ?? 0;
                  const available = Math.max(0, 256 - existingCount);
                  if (available === 0) {
                    setStyleMsg('Custom .PAT pattern limit reached (max 256 patterns per document).');
                    return;
                  }
                  const toAdd = parsed.slice(0, available);
                  onApplyDoc(
                    (d) => ({ ...d, customHatchPatterns: [...(d.customHatchPatterns ?? []), ...toAdd].slice(0, 256) }),
                    `SECTIONSTYLE: Imported ${toAdd.length} custom .PAT hatch pattern(s).`,
                    undefined,
                    (applied) => {
                      if (!mountedRef.current) return;
                      setStyleMsg(applied ? `Imported ${toAdd.map((p) => p.name).join(', ')}.` : 'Could not import .PAT pattern(s) (blocked or unchanged).');
                    },
                  );
                }}
              >
                {tr("Import .PAT Pattern(s)")}
              </button>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const parsedFont = parseLffFont(lffInput, 'custom_lff');
                  const glyphCount = Object.keys(parsedFont.glyphs).length;
                  setStyleMsg(`Validated .LFF stroke font: ${glyphCount} glyph(s) parsed cleanly (letterSpacing=${parsedFont.letterSpacing.toFixed(2)}).`);
                }}
              >
                {tr("Validate .LFF Stroke Font")}
              </button>
            </div>
            <textarea rows={3} value={lffInput} onChange={(e) => setLffInput(e.target.value)} style={{ width: '100%', fontFamily: 'monospace', fontSize: 11 }} />
            {styleMsg && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{styleMsg}</div>}
          </div>
        )}

      </div>
    </div>
  );
};
