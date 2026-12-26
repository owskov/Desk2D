import { useState, type MouseEvent } from 'react';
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
