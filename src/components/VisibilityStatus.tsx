import React, { useMemo } from 'react';
import { type AppLanguage, type CadDocument, canRestoreIsolatedLayers, trUi, tUi } from '@core/index';

type Props = Pick<CadDocument, 'entities' | 'layers' | 'activeSpace'> &
  Partial<Pick<CadDocument, 'currentLayer' | 'layerIsolation' | 'activeTraceId'>> & {
    lang: AppLanguage;
    onShowAllLayers?: () => void;
    onRunCommand?: (cmd: string) => void;
  };

// DE: Sie, FR: vous, NL: je, ES: usted, PT-BR: você, IT: tu
type Labels = [
  hidden: string,
  off: string,
  frozen: string,
  restore: string,
  restoreLayersBtn: string,
  restoreLayersTitle: string,
];
const labels: Record<AppLanguage, Labels> = {
  en: ['Hidden objects', 'Layers off', 'Frozen layers', 'Show all objects without changing layers', 'Restore layers', 'Restore layers to before LAYISO (keeps layers that were already off)'],
  da: ['Skjulte objekter', 'Slukkede lag', 'Frosne lag', 'Vis alle objekter uden at ændre lag', 'Gendan lag', 'Gendan lag fra før LAYISO (bevarer lag, der allerede var slukkede)'],
  de: ['Ausgeblendete Objekte', 'Ausgeschaltete Layer', 'Gefrorene Layer', 'Alle Objekte anzeigen, ohne Layer zu ändern', 'Layer wiederherstellen', 'Layer wie vor LAYISO wiederherstellen (bereits ausgeschaltete Layer bleiben aus)'],
  es: ['Objetos ocultos', 'Capas apagadas', 'Capas congeladas', 'Mostrar todos los objetos sin cambiar las capas', 'Restaurar capas', 'Restaurar las capas al estado previo a LAYISO (mantiene las capas ya apagadas)'],
  fr: ['Objets masqués', 'Calques désactivés', 'Calques gelés', 'Afficher tous les objets sans modifier les calques', 'Restaurer les calques', 'Restaurer les calques tels qu’avant LAYISO (conserve les calques déjà désactivés)'],
  it: ['Oggetti nascosti', 'Layer spenti', 'Layer congelati', 'Mostra tutti gli oggetti senza modificare i layer', 'Ripristina layer', 'Ripristina i layer come prima di LAYISO (mantiene i layer già spenti)'],
  nl: ['Verborgen objecten', 'Uitgeschakelde lagen', 'Bevroren lagen', 'Alle objecten tonen zonder lagen te wijzigen', 'Lagen herstellen', 'Lagen herstellen naar vóór LAYISO (houdt eerder uitgeschakelde lagen uit)'],
  pl: ['Ukryte obiekty', 'Wyłączone warstwy', 'Zamrożone warstwy', 'Pokaż wszystkie obiekty bez zmiany warstw', 'Przywróć warstwy', 'Przywróć warstwy sprzed LAYISO (wcześniej wyłączone pozostają wyłączone)'],
  pt: ['Objetos ocultos', 'Camadas desligadas', 'Camadas congeladas', 'Mostrar todos os objetos sem alterar as camadas', 'Restaurar camadas', 'Restaurar camadas como antes de LAYISO (mantém camadas que já estavam desligadas)'],
  sv: ['Dolda objekt', 'Avstängda lager', 'Frysta lager', 'Visa alla objekt utan att ändra lager', 'Återställ lager', 'Återställ lager som före LAYISO (behåller redan avstängda lager)'],
  no: ['Skjulte objekter', 'Avslåtte lag', 'Fryste lag', 'Vis alle objekter uten å endre lag', 'Gjenopprett lag', 'Gjenopprett lag som før LAYISO (beholder lag som allerede var slått av)'],
  tr: ['Gizli nesneler', 'Kapalı katmanlar', 'Dondurulmuş katmanlar', 'Katmanları değiştirmeden tüm nesneleri göster', 'Katmanları geri yükle', 'Katmanları LAYISO öncesine geri yükle (zaten kapalı katmanlar kapalı kalır)'],
  zh: ['隐藏对象', '已关闭的图层', '已冻结的图层', '显示所有对象，不更改图层', '恢复图层', '恢复到 LAYISO 之前的图层状态（保留原本已关闭的图层）'],
};

export const VisibilityStatus = React.memo(({ entities, layers, activeSpace, currentLayer, layerIsolation, activeTraceId, lang, onRunCommand, onShowAllLayers }: Props) => {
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
  const canRestoreLayers = useMemo(
    () =>
      canRestoreIsolatedLayers({
        entities,
        layers,
        currentLayer: currentLayer ?? '0',
        layerIsolation,
        activeTraceId,
      }),
    [entities, layers, currentLayer, layerIsolation, activeTraceId],
  );

  if (!hidden && !off && !frozen && !canRestoreLayers) return null;
  const [objectsLabel, offLabel, frozenLabel, restoreLabel, restoreLayersBtn, restoreLayersTitle] = labels[lang];
  const showAll = trUi('Show All', lang);
  const layerTitle = canRestoreLayers ? restoreLayersTitle : trUi('Turn On & Thaw All Layers', lang);
  // When objects are hidden too, avoid two adjacent buttons with the same caption.
  const layerLabel = canRestoreLayers ? restoreLayersBtn : hidden ? layerTitle : showAll;
  const layerAction = canRestoreLayers ? onRunCommand && (() => onRunCommand('LAYUNISO')) : onShowAllLayers;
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
      {off > 0 && <strong>{offLabel} {off}</strong>}
      {frozen > 0 && <strong>{frozenLabel} {frozen}</strong>}
      {(off > 0 || frozen > 0 || canRestoreLayers) && layerAction && (activeSpace === 'model' ? (
        <button
          type="button"
          className="st-btn on"
          style={{ height: 24, font: 'inherit', fontWeight: 600 }}
          title={layerTitle}
          aria-label={layerLabel === showAll ? `${showAll} — ${layerTitle}` : layerLabel}
          onClick={layerAction}
        >
          {layerLabel}
        </button>
      ) : (
        <span>{tUi('status.model', lang)} → {layerLabel}</span>
      ))}
    </div>
  );
});
