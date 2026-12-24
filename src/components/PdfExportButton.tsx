import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AppLanguage, CadDocument } from '@core/index';
import type { SheetSetEntry } from '@export/sheetSetOps';
import { checkPdfCjkText, type PdfCjkCheck } from '@export/index';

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

// Chinese, Japanese and Korean text: shown before export when a character cannot be embedded in the PDF.
type CjkCopy = [heading: string, missing: string, unavailable: string, missingLabel: string, proceed: string, checking: string];
/** Exported for the language checks in PdfExportButton.test.ts. */
export const cjkCopy: Record<AppLanguage, CjkCopy> = {
  da: ['Asiatiske tegn i PDF’en', 'Disse tekster har tegn, som PDF-skriften ikke indeholder. I PDF’en vises de som kasser, men de kan stadig søges og kopieres.', 'Skriften til kinesisk, japansk og koreansk kunne ikke hentes (er du offline?). Disse tekster kan kun læses hos modtagere, der selv har sådanne skrifter.', 'Mangler', 'Eksportér alligevel', 'Kontrollerer skrift …'],
  en: ['Asian characters in the PDF', 'These texts contain characters that the PDF font does not include. The PDF shows them as boxes, but they can still be searched and copied.', 'The font for Chinese, Japanese and Korean could not be loaded (are you offline?). These texts are only readable for recipients who have such fonts installed.', 'Missing', 'Export anyway', 'Checking font…'],
  de: ['Asiatische Zeichen in der PDF', 'Diese Texte enthalten Zeichen, die die PDF-Schrift nicht enthält. Die PDF zeigt sie als Kästchen, sie lassen sich aber weiterhin suchen und kopieren.', 'Die Schrift für Chinesisch, Japanisch und Koreanisch konnte nicht geladen werden (sind Sie offline?). Diese Texte sind nur für Empfänger lesbar, die solche Schriften installiert haben.', 'Fehlt', 'Trotzdem exportieren', 'Schrift wird geprüft …'],
  es: ['Caracteres asiáticos en el PDF', 'Estos textos contienen caracteres que la fuente del PDF no incluye. El PDF los muestra como cuadros, pero se pueden seguir buscando y copiando.', 'No se pudo cargar la fuente para chino, japonés y coreano (¿está sin conexión?). Estos textos solo serán legibles para destinatarios que tengan esas fuentes instaladas.', 'Faltan', 'Exportar de todos modos', 'Comprobando la fuente…'],
  fr: ['Caractères asiatiques dans le PDF', 'Ces textes contiennent des caractères absents de la police du PDF. Le PDF les affiche sous forme de carrés, mais ils restent consultables par recherche et copie.', 'La police pour le chinois, le japonais et le coréen n’a pas pu être chargée (êtes-vous hors ligne ?). Ces textes ne seront lisibles que pour les destinataires qui ont de telles polices installées.', 'Manquants', 'Exporter quand même', 'Vérification de la police…'],
  it: ['Caratteri asiatici nel PDF', 'Questi testi contengono caratteri non inclusi nel font del PDF. Il PDF li mostra come riquadri, ma restano ricercabili e copiabili.', 'Impossibile caricare il font per cinese, giapponese e coreano (sei offline?). Questi testi saranno leggibili solo per i destinatari che hanno tali font installati.', 'Mancanti', 'Esporta comunque', 'Verifica del font…'],
  nl: ['Aziatische tekens in de PDF', 'Deze teksten bevatten tekens die het PDF-lettertype niet bevat. De PDF toont ze als vakjes, maar ze blijven doorzoekbaar en kopieerbaar.', 'Het lettertype voor Chinees, Japans en Koreaans kon niet worden geladen (ben je offline?). Deze teksten zijn alleen leesbaar voor ontvangers die zulke lettertypen hebben geïnstalleerd.', 'Ontbreekt', 'Toch exporteren', 'Lettertype controleren…'],
  pl: ['Znaki azjatyckie w pliku PDF', 'Te teksty zawierają znaki, których nie ma w czcionce PDF. W pliku PDF pojawią się jako kwadraty, ale nadal można je wyszukiwać i kopiować.', 'Nie udało się wczytać czcionki dla chińskiego, japońskiego i koreańskiego (czy jesteś offline?). Te teksty będą czytelne tylko dla odbiorców, którzy mają takie czcionki.', 'Brakuje', 'Eksportuj mimo to', 'Sprawdzanie czcionki…'],
  pt: ['Caracteres asiáticos no PDF', 'Estes textos contêm caracteres que a fonte do PDF não inclui. O PDF os mostra como quadrados, mas eles ainda podem ser pesquisados e copiados.', 'Não foi possível carregar a fonte para chinês, japonês e coreano (você está offline?). Estes textos só serão legíveis para destinatários que tenham essas fontes instaladas.', 'Faltando', 'Exportar mesmo assim', 'Verificando a fonte…'],
  sv: ['Asiatiska tecken i PDF-filen', 'De här texterna har tecken som PDF-teckensnittet inte innehåller. PDF-filen visar dem som rutor, men de går fortfarande att söka efter och kopiera.', 'Teckensnittet för kinesiska, japanska och koreanska kunde inte hämtas (är du offline?). De här texterna kan bara läsas av mottagare som har sådana teckensnitt installerade.', 'Saknas', 'Exportera ändå', 'Kontrollerar teckensnitt …'],
  no: ['Asiatiske tegn i PDF-filen', 'Disse tekstene har tegn som PDF-skriften ikke inneholder. PDF-filen viser dem som bokser, men de kan fortsatt søkes etter og kopieres.', 'Skriften for kinesisk, japansk og koreansk kunne ikke hentes (er du frakoblet?). Disse tekstene kan bare leses av mottakere som har slike skrifter installert.', 'Mangler', 'Eksporter likevel', 'Kontrollerer skrift …'],
  tr: ['PDF’de Asya karakterleri', 'Bu metinler, PDF yazı tipinde bulunmayan karakterler içeriyor. PDF bunları kutu olarak gösterir, ancak yine de aranabilir ve kopyalanabilirler.', 'Çince, Japonca ve Korece yazı tipi yüklenemedi (çevrimdışı mısınız?). Bu metinler yalnızca bu yazı tiplerinin yüklü olduğu alıcılarda okunabilir.', 'Eksik', 'Yine de dışa aktar', 'Yazı tipi denetleniyor…'],
  zh: ['PDF 中的亚洲文字', '这些文本包含 PDF 字体中没有的字符。PDF 中会将其显示为方框，但仍可搜索和复制。', '无法加载中文、日文和韩文字体（是否处于离线状态？）。只有安装了此类字体的接收者才能阅读这些文本。', '缺少', '仍然导出', '正在检查字体…'],
};

function sourceDocs(source: Source): CadDocument[] {
  if (!source) return [];
  if ('entities' in source) return [source];
  return Array.from(new Set(source.map((e) => e.doc)));
}

const shortText = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 80 ? `${one.slice(0, 79)}…` : one;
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
  const [pending, setPending] = useState<{ source: Source; warnings: Warning[]; cjk: PdfCjkCheck | null } | null>(null);
  const [checking, setChecking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const latestSource = useRef(source);
  latestSource.current = source;
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const id = useId();
  const [heading, message, back, proceed] = copy[lang];
  const [cjkHeading, cjkMissing, cjkUnavailable, cjkMissingLabel, cjkProceed, cjkChecking] = cjkCopy[lang];

  const request = async () => {
    if (checking) return;
    const asked = source;
    const warnings = hiddenPdfSources(asked);
    // Loads the bundled CJK font only when the drawing or the title block in the UI language has such text.
    setChecking(true);
    let cjk: PdfCjkCheck | null = null;
    try {
      cjk = await checkPdfCjkText(sourceDocs(asked), { lang });
    } catch {
      cjk = null;
    } finally {
      if (mounted.current) setChecking(false);
    }
    if (!mounted.current || latestSource.current !== asked) return;
    const cjkIssue = cjk && !cjk.ok ? cjk : null;
    if (warnings.length || cjkIssue) setPending({ source: asked, warnings, cjk: cjkIssue });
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
        disabled={buttonProps.disabled || checking}
        aria-busy={checking || undefined}
        title={checking ? cjkChecking : undefined}
        onClick={e => { e.preventDefault(); void request(); }}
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
          <div className="modal-header"><h3 id={id}>{pending.warnings.length ? heading : cjkHeading}</h3></div>
          <div className="modal-body confirm-dialog-body" id={id + '-body'} tabIndex={-1}>
            {pending.warnings.length > 0 && (
              <>
                <p className="confirm-dialog-message">{message}</p>
                <ul style={{ margin: 0, paddingInlineStart: 0, listStyle: 'none' }}>
                  {pending.warnings.map(({ name, hidden, sheets }, index) => (
                    <li key={index}><bdi>{name}</bdi>{sheets.length > 0 && ` (${sheets.join(', ')})`} · <strong>{hidden}</strong></li>
                  ))}
                </ul>
              </>
            )}
            {pending.cjk && (
              <div data-testid="pdf-cjk-warning">
                {pending.warnings.length > 0 && <h4 style={{ margin: '12px 0 4px' }}>{cjkHeading}</h4>}
                <p className="confirm-dialog-message">{pending.cjk.fontUnavailable ? cjkUnavailable : cjkMissing}</p>
                <ul style={{ margin: 0, paddingInlineStart: 0, listStyle: 'none' }}>
                  {pending.cjk.texts.slice(0, 20).map(({ text, missing }, index) => (
                    <li key={index}>
                      <bdi>{shortText(text)}</bdi>
                      {!pending.cjk!.fontUnavailable && <> · {cjkMissingLabel}: <bdi><strong>{missing.join(' ')}</strong></bdi></>}
                    </li>
                  ))}
                  {pending.cjk.texts.length > 20 && <li>… +{pending.cjk.texts.length - 20}</li>}
                </ul>
              </div>
            )}
          </div>
          <div className="modal-footer" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="btn-secondary" onClick={() => finish(false)}>{back}</button>
            <button type="button" className="btn-primary" onClick={() => finish(true)}>{pending.cjk ? cjkProceed : proceed}</button>
          </div>
        </dialog>
      )}
    </>
  );
}
