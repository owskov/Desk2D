import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import type { AppLanguage, CadDocument } from '@core/index';
import type { SheetSetEntry } from '@export/sheetSetOps';

type Source = CadDocument | readonly (Pick<SheetSetEntry, 'doc' | 'fileName' | 'sheetNumber'> & { tabId?: string })[] | null;
type Warning = { name: string; hidden: number; sheets: string[] };

// Count the same top-level flags as Show All. Neither layer states nor page count affect this number.
export function hiddenPdfSources(source: Source): Warning[] {
  if (!source) return [];
  const entries = 'entities' in source ? [{ doc: source, fileName: source.name, sheetNumber: '' }] : source;
  const seen = new Map<CadDocument | string, Warning | null>();
  const groups: { doc: CadDocument; row: Warning }[] = [];
  for (const entry of entries) {
    const { doc, fileName, sheetNumber } = entry;
    const key = ('tabId' in entry && entry.tabId) || doc;
    let row = seen.get(key);
    if (row === undefined) {
      let hidden = 0;
      for (const e of doc.entities) if (e.visible === false) hidden++;
      row = null;
      if (hidden) {
        // Loading a saved sheet set creates a separate copy per sheet. Only compare snapshots
        // for ambiguous copies, since even an id and file name can refer to different revisions.
        row = key !== doc ? null : groups.find(g => g.doc.id === doc.id && g.row.name === fileName && g.row.hidden === hidden
          && JSON.stringify(g.doc) === JSON.stringify(doc))?.row ?? null;
        if (!row) {
          row = { name: fileName, hidden, sheets: [] };
          groups.push({ doc, row });
        }
      }
      seen.set(key, row);
    }
    if (row && sheetNumber) row.sheets.push(sheetNumber);
  }
  return groups.map(g => g.row);
}

type Copy = [heading: string, message: string, back: string, proceed: string];
const copy: Record<AppLanguage, Copy> = {
  da: ['Skjulte objekter pr. tegning', 'De skjulte objekter kommer ikke med i PDF’en.', 'Tilbage', 'Fortsæt uden skjulte objekter'],
  en: ['Hidden objects per drawing', 'Hidden objects will be omitted from the PDF.', 'Back', 'Continue without hidden objects'],
  de: ['Ausgeblendete Objekte pro Zeichnung', 'Ausgeblendete Objekte werden nicht in die PDF übernommen.', 'Zurück', 'Ohne ausgeblendete Objekte fortfahren'],
  es: ['Objetos ocultos por dibujo', 'Los objetos ocultos se excluirán del PDF.', 'Volver', 'Continuar sin objetos ocultos'],
  fr: ['Objets masqués par dessin', 'Les objets masqués seront exclus du PDF.', 'Retour', 'Continuer sans les objets masqués'],
  it: ['Oggetti nascosti per disegno', 'Gli oggetti nascosti saranno esclusi dal PDF.', 'Indietro', 'Continua senza gli oggetti nascosti'],
  nl: ['Verborgen objecten per tekening', 'Verborgen objecten komen niet in de PDF.', 'Terug', 'Doorgaan zonder verborgen objecten'],
  pl: ['Ukryte obiekty w poszczególnych rysunkach', 'Ukryte obiekty zostaną pominięte w pliku PDF.', 'Wstecz', 'Kontynuuj bez ukrytych obiektów'],
  pt: ['Objetos ocultos por desenho', 'Os objetos ocultos serão excluídos do PDF.', 'Voltar', 'Continuar sem objetos ocultos'],
  sv: ['Dolda objekt per ritning', 'Dolda objekt tas inte med i PDF-filen.', 'Tillbaka', 'Fortsätt utan dolda objekt'],
  no: ['Skjulte objekter per tegning', 'Skjulte objekter tas ikke med i PDF-filen.', 'Tilbake', 'Fortsett uten skjulte objekter'],
  tr: ['Çizim başına gizli nesneler', 'Gizli nesneler PDF dosyasına alınmaz.', 'Geri', 'Gizli nesneler olmadan devam et'],
  zh: ['各图纸中的隐藏对象', '隐藏对象不会包含在 PDF 中。', '返回', '不含隐藏对象继续'],
};

interface Props {
  source: Source;
  lang: AppLanguage;
  onExport: () => void;
  disabled?: boolean;
  type?: 'button' | 'submit';
  children: React.ReactNode;
  'data-testid'?: string;
}

export function PdfExportButton({ source, lang, onExport, children, ...buttonProps }: Props) {
  const [pending, setPending] = useState<{ source: Source; warnings: Warning[] } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [heading, message, back, proceed] = copy[lang];

  const request = () => {
    const warnings = hiddenPdfSources(source);
    if (warnings.length) setPending({ source, warnings });
    else onExport();
  };
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    // An externally refreshed drawing or sheet set needs its own decision.
    if (pending?.source !== source || buttonProps.disabled) {
      setPending(null);
      return;
    }
    node.showModal();
    node.querySelector('button')?.focus(); // Back is the safe default, even with a scrollable list.
    return () => node.close();
  }, [pending, source, buttonProps.disabled]);

  const finish = (accepted: boolean) => {
    if (!dialog.current?.open) return;
    dialog.current.close();
    setPending(null);
    trigger.current?.focus();
    if (accepted) onExport();
  };

  return (
    <>
      <button
        type="button" {...buttonProps} ref={trigger} className="btn-primary"
        onClick={e => { e.preventDefault(); request(); }}
        onKeyDown={e => { if (e.repeat && (e.key === 'Enter' || e.key === 'Escape')) e.preventDefault(); }}
      >
        {children}
      </button>
      {pending && (
        <dialog
          ref={dialog}
          role="alertdialog"
          aria-modal="true"
          className="modal-card confirm-dialog-card"
          style={{ margin: 'auto', padding: 0, color: 'var(--text-main)', overflowWrap: 'anywhere' }}
          aria-labelledby={id}
          aria-describedby={id + '-body'}
          onCancel={e => { e.preventDefault(); finish(false); }}
          onKeyDownCapture={e => {
            // Keep the underlying dialog's Escape handler and Tab trap out of this decision.
            e.stopPropagation();
            if (e.key === 'Escape') {
              e.preventDefault();
              finish(false);
            } else if (e.key === 'Tab') {
              e.preventDefault();
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button, [tabindex]'))
                .filter(el => el.tagName === 'BUTTON' || el.scrollHeight > el.clientHeight);
              const index = items.findIndex(el => el === document.activeElement);
              const next = index < 0 ? (e.shiftKey ? -1 : 0) : index + (e.shiftKey ? -1 : 1);
              items[(next + items.length) % items.length].focus();
            } else if (e.repeat && e.key === 'Enter') {
              e.preventDefault();
            } else if ((e.ctrlKey || e.metaKey) && ['n', 'w', 's', 'p'].includes(e.key?.toLowerCase())) {
              e.preventDefault();
            }
          }}
        >
          <div className="modal-header"><h3 id={id}>{heading}</h3></div>
          <div className="modal-body confirm-dialog-body" id={id + '-body'} tabIndex={-1}>
            <p className="confirm-dialog-message">{message}</p>
            <ul style={{ margin: 0, paddingInlineStart: 0, listStyle: 'none' }}>
              {pending.warnings.map(({ name, hidden, sheets }, index) => (
                <li key={index}><bdi>{name}</bdi>{sheets.length > 0 && ` (${sheets.join(', ')})`} · <strong>{hidden}</strong></li>
              ))}
            </ul>
          </div>
          <div className="modal-footer" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="btn-secondary" onClick={() => finish(false)}>{back}</button>
            <button type="button" className="btn-primary" onClick={() => finish(true)}>{proceed}</button>
          </div>
        </dialog>
      )}
    </>
  );
}
