import React, { useMemo } from 'react';
import { type AppLanguage, type CadDocument, trUi, tUi } from '@core/index';

type Props = Pick<CadDocument, 'entities' | 'layers' | 'activeSpace'> & {
  lang: AppLanguage;
  onRunCommand?: (cmd: string) => void;
};

type Labels = [hidden: string, off: string, frozen: string, restore: string];
const labels: Record<AppLanguage, Labels> = {
  en: ['Hidden objects', 'Layers off', 'Frozen layers', 'Show all objects without changing layers'],
  da: ['Skjulte objekter', 'Slukkede lag', 'Frosne lag', 'Vis alle objekter uden at ændre lag'],
  de: ['Ausgeblendete Objekte', 'Ausgeschaltete Layer', 'Gefrorene Layer', 'Alle Objekte anzeigen, ohne Layer zu ändern'],
  es: ['Objetos ocultos', 'Capas apagadas', 'Capas congeladas', 'Mostrar todos los objetos sin cambiar las capas'],
  fr: ['Objets masqués', 'Calques désactivés', 'Calques gelés', 'Afficher tous les objets sans modifier les calques'],
  it: ['Oggetti nascosti', 'Layer spenti', 'Layer congelati', 'Mostra tutti gli oggetti senza modificare i layer'],
  nl: ['Verborgen objecten', 'Uitgeschakelde lagen', 'Bevroren lagen', 'Alle objecten tonen zonder lagen te wijzigen'],
  pl: ['Ukryte obiekty', 'Wyłączone warstwy', 'Zamrożone warstwy', 'Pokaż wszystkie obiekty bez zmiany warstw'],
  pt: ['Objetos ocultos', 'Camadas desligadas', 'Camadas congeladas', 'Mostrar todos os objetos sem alterar as camadas'],
  sv: ['Dolda objekt', 'Avstängda lager', 'Frysta lager', 'Visa alla objekt utan att ändra lager'],
  no: ['Skjulte objekter', 'Avslåtte lag', 'Fryste lag', 'Vis alle objekter uten å endre lag'],
  tr: ['Gizli nesneler', 'Kapalı katmanlar', 'Dondurulmuş katmanlar', 'Katmanları değiştirmeden tüm nesneleri göster'],
  zh: ['隐藏对象', '已关闭的图层', '已冻结的图层', '显示所有对象，不更改图层'],
};

export const VisibilityStatus = React.memo(({ entities, layers, activeSpace, lang, onRunCommand }: Props) => {
  // Match UNISOLATEOBJECTS exactly. Layer visibility and nested block contents are independent.
  const hidden = useMemo(() => {
    let count = 0;
    for (const entity of entities) if (entity.visible === false) count++;
    return count;
  }, [entities]);
  const { off, frozen } = useMemo(() => {
    let off = 0;
    let frozen = 0;
    for (const layer of layers) {
      if (!layer.visible) off++;
      if (layer.frozen) frozen++;
    }
    return { off, frozen };
  }, [layers]);

  if (!hidden && !off && !frozen) return null;
  const [objectsLabel, offLabel, frozenLabel, restoreLabel] = labels[lang];
  const showAll = trUi('Show All', lang);
  return (
    <div
      role="status"
      aria-atomic="true"
      style={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px',
        flexShrink: 0, padding: '4px 10px', fontSize: 12, color: 'var(--text-main)',
        background: 'var(--bg-panel)', borderTop: '1px solid var(--border)',
      }}
    >
      {hidden > 0 && (
        <>
          <strong>{objectsLabel} {hidden}</strong>
          {onRunCommand && (activeSpace === 'model' ? (
            <button
              type="button"
              className="st-btn on"
              style={{ height: 24, font: 'inherit', fontWeight: 600 }}
              title={restoreLabel}
              onClick={() => onRunCommand('UNISOLATEOBJECTS')}
            >
              {showAll}
            </button>
          ) : (
            <span>{tUi('status.model', lang)} → {showAll}</span>
          ))}
        </>
      )}
      {off > 0 && <span>{offLabel} {off}</span>}
      {frozen > 0 && <span>{frozenLabel} {frozen}</span>}
    </div>
  );
});
