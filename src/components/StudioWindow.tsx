import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useUiI18n } from './UiLanguageContext';
import type { AppLanguage } from '@core/i18n';

const labels: Record<AppLanguage, [string, string]> = {
  en: ['Maximize', 'Restore window'], da: ['Maksimér', 'Gendan vindue'],
  de: ['Maximieren', 'Fenster wiederherstellen'], es: ['Maximizar', 'Restaurar ventana'],
  fr: ['Agrandir', 'Restaurer la fenêtre'], it: ['Ingrandisci', 'Ripristina finestra'],
  nl: ['Maximaliseren', 'Venster herstellen'], pl: ['Maksymalizuj', 'Przywróć okno'],
  pt: ['Maximizar', 'Restaurar janela'], sv: ['Maximera', 'Återställ fönster'],
  no: ['Maksimer', 'Gjenopprett vindu'], tr: ['Ekranı kapla', 'Pencereyi geri yükle'],
  zh: ['最大化', '还原窗口'],
};

export function useStudioWindow(id: string) {
  const { lang } = useUiI18n();
  const key = 'desk2d_studio_maximized_v1_' + id;
  const [maximized, setMaximized] = useState(() => {
    try { return localStorage.getItem(key) === '1'; } catch { return false; }
  });
  const toggle = () => {
    setMaximized(!maximized);
    try { localStorage.setItem(key, maximized ? '0' : '1'); } catch { /* session only */ }
  };
  const label = labels[lang][maximized ? 1 : 0];
  return {
    onDoubleClick(event: MouseEvent) {
      if (!(event.target as Element).closest('button, input, select, a, label')) toggle();
    },
    button: (
      <button type="button" className="studio-maximize" data-testid="studio-maximize"
        aria-label={label} title={label} aria-pressed={maximized} onClick={toggle}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
          {maximized ? <path d="M5 5V2.5h8.5V11H11 M2.5 5.5h8v8h-8z" /> : <rect x="2.5" y="2.5" width="11" height="11" />}
        </svg>
      </button>
    ),
  };
}


const previewLabels: Record<AppLanguage, [string, string, string]> = {
  en: ['Full screen', 'Back', 'Fit page'], da: ['Fuldskærm', 'Tilbage', 'Tilpas'],
  de: ['Vollbild', 'Zurück', 'Ganze Seite'], es: ['Pantalla completa', 'Volver', 'Ajustar página'],
  fr: ['Plein écran', 'Retour', 'Page entière'], it: ['Schermo intero', 'Indietro', 'Adatta pagina'],
  nl: ['Volledig scherm', 'Terug', 'Pagina passend'], pl: ['Pełny ekran', 'Wróć', 'Dopasuj stronę'],
  pt: ['Ecrã inteiro', 'Voltar', 'Ajustar página'], sv: ['Helskärm', 'Tillbaka', 'Anpassa sidan'],
  no: ['Fullskjerm', 'Tilbake', 'Tilpass side'], tr: ['Tam ekran', 'Geri', 'Sayfayı sığdır'],
  zh: ['全屏', '返回', '适合页面'],
};

export function PreviewControls({ fit }: { fit?: () => void }) {
  const { lang } = useUiI18n();
  const [full, setFull] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const [expand, back, fitPage] = previewLabels[lang];
  useEffect(() => {
    const card = button.current?.closest('.modal-card');
    const onKey = (e: KeyboardEvent) => {
      if (!card || e.defaultPrevented || e.isComposing) return;
      const target = e.target as HTMLElement;
      if (target !== document.body && !card.contains(target)) return;
      const toggle = !e.ctrlKey && !e.altKey && !e.metaKey &&
        e.key?.toLowerCase() === 'f' && !target.isContentEditable && !target.closest('input, textarea, select');
      // Holding Escape while returning from full screen must not dismiss the dialog as well.
      if (!toggle && !(e.key === 'Escape' && (full || (e.repeat && target === button.current)))) return;
      e.stopPropagation();
      e.preventDefault();
      if (!e.repeat) {
        button.current?.focus({ preventScroll: true });
        setFull(!full);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [full]);
  return <>
    {fit && <button className="mini-btn" type="button" onClick={fit} data-testid="plot-fit">{fitPage}</button>}
    <button className="mini-btn studio-expand" type="button" ref={button} data-testid="studio-expand"
      aria-pressed={full} onClick={() => setFull(!full)}>
      {full ? back + ' (Esc)' : expand + ' (F)'}
    </button>
  </>;
}
