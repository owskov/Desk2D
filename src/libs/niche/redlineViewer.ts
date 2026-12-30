// ============================================================================
// FR-043: Offline Shareable HTML Redline Viewer (True CAD World Coords via SVG CTM)
// ============================================================================
import { Point2D, pt } from '@geom/index';
import { CadDocument, CadEntity, type DimStyle, createId, makeBaseProps, TraceOverlay } from '@core/index';
import { exportDocumentToSvg } from '@export/index';

export interface RedlinePayload {
  format: 'Desk2D-Redlines';
  version: 1;
  coordSpace?: 'cad-world-v1';
  drawingId?: string;
  /** Drawing name at export time, so a mismatch warning can name the right drawing. */
  drawingName?: string;
  author: string;
  createdAt: string;
  notes: Array<{ x: number; y: number; text: string }>;
  strokes: Array<{ points: Point2D[]; color?: string }>;
}

/** Colour used for review markups (Trace layers and client redlines). */
const MARKUP_RED = '#f43f5e';

/**
 * Viewer UI texts in the 13 app languages. The page speaks the language of the app that saved it; a page saved
 * without one picks the reviewer's browser language and falls back to English.
 */
const VIEWER_TEXTS: Record<string, Record<string, string>> = {
  en: {
    pan: 'Move / zoom', pen: 'Draw', note: 'Add note', undo: 'Undo', save: 'Save my comments',
    title: 'Desk2D Offline Review', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
    name: 'Your name', notePrompt: 'Write your note', ok: 'Add', cancel: 'Cancel',
    help: 'Draw or add notes on the drawing, then click "Save my comments" and send the saved file back.',
    saved: 'Saved. Send the file back to the person who sent you this drawing.',
  },
  da: {
    pan: 'Flyt / zoom', pen: 'Tegn', note: 'Tilføj note', undo: 'Fortryd', save: 'Gem mine kommentarer',
    title: 'Desk2D Gennemgang', zoomIn: 'Zoom ind', zoomOut: 'Zoom ud',
    name: 'Dit navn', notePrompt: 'Skriv din note', ok: 'Tilføj', cancel: 'Annuller',
    help: 'Tegn eller skriv noter på tegningen, klik "Gem mine kommentarer", og send den gemte fil tilbage.',
    saved: 'Gemt. Send filen tilbage til den, der sendte dig tegningen.',
  },
  de: {
    pan: 'Verschieben / Zoom', pen: 'Zeichnen', note: 'Notiz', undo: 'Rückgängig', save: 'Kommentare speichern',
    title: 'Desk2D Offline-Prüfung', zoomIn: 'Vergrößern', zoomOut: 'Verkleinern',
    name: 'Ihr Name', notePrompt: 'Notiz eingeben', ok: 'Hinzufügen', cancel: 'Abbrechen',
    help: 'Zeichnen oder Notizen setzen, dann "Kommentare speichern" klicken und die Datei zurücksenden.',
    saved: 'Gespeichert. Senden Sie die Datei an den Absender zurück.',
  },
  nl: {
    pan: 'Verplaatsen / zoom', pen: 'Tekenen', note: 'Notitie', undo: 'Ongedaan', save: 'Opmerkingen opslaan',
    title: 'Desk2D Offline Review', zoomIn: 'Inzoomen', zoomOut: 'Uitzoomen',
    name: 'Uw naam', notePrompt: 'Schrijf uw notitie', ok: 'Toevoegen', cancel: 'Annuleren',
    help: 'Teken of plaats notities, klik op "Opmerkingen opslaan" en stuur het bestand terug.',
    saved: 'Opgeslagen. Stuur het bestand terug naar de afzender.',
  },
  sv: {
    pan: 'Flytta / zooma', pen: 'Rita', note: 'Lägg till anteckning', undo: 'Ångra', save: 'Spara mina kommentarer',
    title: 'Desk2D Granskning', zoomIn: 'Zooma in', zoomOut: 'Zooma ut',
    name: 'Ditt namn', notePrompt: 'Skriv din anteckning', ok: 'Lägg till', cancel: 'Avbryt',
    help: 'Rita eller skriv anteckningar på ritningen, klicka på "Spara mina kommentarer" och skicka tillbaka den sparade filen.',
    saved: 'Sparat. Skicka tillbaka filen till den som skickade ritningen till dig.',
  },
  no: {
    pan: 'Flytt / zoom', pen: 'Tegn', note: 'Legg til notat', undo: 'Angre', save: 'Lagre kommentarene mine',
    title: 'Desk2D Gjennomgang', zoomIn: 'Zoom inn', zoomOut: 'Zoom ut',
    name: 'Ditt navn', notePrompt: 'Skriv notatet ditt', ok: 'Legg til', cancel: 'Avbryt',
    help: 'Tegn eller skriv notater på tegningen, klikk «Lagre kommentarene mine», og send den lagrede filen tilbake.',
    saved: 'Lagret. Send filen tilbake til den som sendte deg tegningen.',
  },
  fr: {
    pan: 'Déplacer / zoom', pen: 'Dessiner', note: 'Ajouter une note', undo: 'Défaire', save: 'Enregistrer mes commentaires',
    title: 'Desk2D Revue hors ligne', zoomIn: 'Zoom avant', zoomOut: 'Zoom arrière',
    name: 'Votre nom', notePrompt: 'Écrivez votre note', ok: 'Ajouter', cancel: 'Annuler',
    help: 'Dessinez ou ajoutez des notes sur le dessin, cliquez sur « Enregistrer mes commentaires » et renvoyez le fichier enregistré.',
    saved: 'Enregistré. Renvoyez le fichier à la personne qui vous a envoyé ce dessin.',
  },
  es: {
    pan: 'Mover / zoom', pen: 'Dibujar', note: 'Añadir nota', undo: 'Deshacer', save: 'Guardar mis comentarios',
    title: 'Desk2D Revisión sin conexión', zoomIn: 'Acercar', zoomOut: 'Alejar',
    name: 'Su nombre', notePrompt: 'Escriba su nota', ok: 'Añadir', cancel: 'Cancelar',
    help: 'Dibuje o añada notas en el dibujo, haga clic en «Guardar mis comentarios» y devuelva el archivo guardado.',
    saved: 'Guardado. Devuelva el archivo a la persona que le envió este dibujo.',
  },
  it: {
    pan: 'Sposta / zoom', pen: 'Disegna', note: 'Aggiungi nota', undo: 'Indietro', save: 'Salva i miei commenti',
    title: 'Desk2D Revisione offline', zoomIn: 'Ingrandisci', zoomOut: 'Riduci',
    name: 'Il tuo nome', notePrompt: 'Scrivi la tua nota', ok: 'Aggiungi', cancel: 'Annulla',
    help: 'Disegna o aggiungi note sul disegno, fai clic su «Salva i miei commenti» e rimanda il file salvato.',
    saved: 'Salvato. Rimanda il file a chi ti ha inviato questo disegno.',
  },
  pt: {
    pan: 'Mover / zoom', pen: 'Desenhar', note: 'Adicionar nota', undo: 'Desfazer', save: 'Salvar meus comentários',
    title: 'Desk2D Revisão offline', zoomIn: 'Aproximar', zoomOut: 'Afastar',
    name: 'Seu nome', notePrompt: 'Escreva sua nota', ok: 'Adicionar', cancel: 'Cancelar',
    help: 'Desenhe ou adicione notas no desenho, clique em "Salvar meus comentários" e envie de volta o arquivo salvo.',
    saved: 'Salvo. Envie o arquivo de volta para quem enviou este desenho para você.',
  },
  pl: {
    pan: 'Przesuń / powiększ', pen: 'Rysuj', note: 'Dodaj notatkę', undo: 'Cofnij', save: 'Zapisz moje komentarze',
    title: 'Desk2D Przegląd offline', zoomIn: 'Powiększ', zoomOut: 'Pomniejsz',
    name: 'Twoje imię', notePrompt: 'Wpisz notatkę', ok: 'Dodaj', cancel: 'Anuluj',
    help: 'Rysuj lub dodawaj notatki na rysunku, kliknij „Zapisz moje komentarze” i odeślij zapisany plik.',
    saved: 'Zapisano. Odeślij plik osobie, która wysłała Ci ten rysunek.',
  },
  tr: {
    pan: 'Taşı / yakınlaştır', pen: 'Çiz', note: 'Not ekle', undo: 'Geri al', save: 'Yorumlarımı kaydet',
    title: 'Desk2D Çevrimdışı İnceleme', zoomIn: 'Yakınlaştır', zoomOut: 'Uzaklaştır',
    name: 'Adınız', notePrompt: 'Notunuzu yazın', ok: 'Ekle', cancel: 'İptal',
    help: 'Çizime çizin veya not ekleyin, "Yorumlarımı kaydet" düğmesine tıklayın ve kaydedilen dosyayı geri gönderin.',
    saved: 'Kaydedildi. Dosyayı size bu çizimi gönderen kişiye geri gönderin.',
  },
  zh: {
    pan: '平移 / 缩放', pen: '绘制', note: '添加批注', undo: '撤销', save: '保存我的批注',
    title: 'Desk2D 离线审阅', zoomIn: '放大', zoomOut: '缩小',
    name: '您的姓名', notePrompt: '输入批注', ok: '添加', cancel: '取消',
    help: '在图纸上绘制或添加批注，然后点击“保存我的批注”，并将保存的文件发回。',
    saved: '已保存。请将文件发回给向您发送此图纸的人。',
  },
};

function jsonForScript(value: unknown): string {
  // Safe inside an inline <script>: never let data close the tag.
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** Layer for shown Trace comments on the review page: always on, so a comment drawn on a layer that was
 * turned off later is still exported — the canvas keeps showing it too. */
const REVIEW_MARKUP_LAYER = '__DESK2D_REVIEW_MARKUP__';

// Strip the source overlays and custom SVG metadata before rendering. Only the
// exact objects picked for this export may enter the offline page.
function reviewDrawing(source: CadDocument, lang: string | null, selected?: ReadonlySet<CadEntity>): CadDocument {
  // Localize generated dimension labels only. Coordinates, user text and
  // explicit style/entity separators must retain their original meaning.
  const comma = lang && (1.5).toLocaleString(lang).includes(',');
  const forPage = (style: DimStyle): DimStyle => comma && !style.decimalSeparator
    ? { ...style, decimalSeparator: ',' } : style;
  const doc = {
    ...source, traces: [], activeTraceId: null, customProperties: {},
    dimStyle: forPage(source.dimStyle), dimStyles: source.dimStyles?.map(forPage),
  };
  if (!selected?.size) return doc;
  const extra: CadEntity[] = [];
  for (const tr of source.traces ?? []) {
    for (const e of tr.entities) {
      if (!selected.has(e)) continue;
      extra.push({ ...e, visible: true, layer: REVIEW_MARKUP_LAYER, ...(e.color === 'BYLAYER' || e.color === 'BYBLOCK' ? { color: MARKUP_RED } : {}) });
    }
  }
  if (extra.length === 0) return doc;
  const base = doc.layers.find((l) => l.name === '0') ?? doc.layers[0];
  const markupLayer = { ...base, name: REVIEW_MARKUP_LAYER, color: MARKUP_RED, visible: true, frozen: false, locked: false, printable: true };
  return { ...doc, layers: [...doc.layers, markupLayer], entities: [...doc.entities, ...extra] };
}

/**
 * FR-043: Export a standalone offline HTML review file with restrictive CSP and exact SVG CTM
 * world-coordinate projection (`svgEl.getScreenCTM().inverse()` -> `{ x: svgPt.x, y: -svgPt.y }`).
 * The page works with mouse and touch, speaks `lang` (the app language that saved it; without one the reviewer's
 * browser language), asks for the reviewer's name and saves `<drawing>_redlines_<name>_<date>_<time>.json`, so
 * several reviewers never collide.
 */
export function exportShareableRedlineHtml(doc: CadDocument, title?: string, lang?: string, selected?: ReadonlySet<CadEntity>): string {
  const escapeHtml = (text: string) => text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const safeTitle = escapeHtml(title ?? doc.name);
  const fixedLang = lang && VIEWER_TEXTS[lang] ? lang : null;
  const pageTitle = escapeHtml(VIEWER_TEXTS[fixedLang ?? 'en'].title);
  const safeDrawingId = doc.id.replace(/[^a-zA-Z0-9_-]/g, '');
  // Strip XML prolog for valid HTML5 inline SVG
  const rawSvg = exportDocumentToSvg(reviewDrawing(doc, fixedLang, selected), { theme: 'dark', background: true, monochrome: false, underlays: true });
  const svg = rawSvg.replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, '');
  const cfg = {
    texts: VIEWER_TEXTS,
    drawingId: safeDrawingId,
    drawingName: title ?? doc.name,
    lang: fixedLang,
  };
  return `<!DOCTYPE html>
<html lang="${fixedLang ?? 'en'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none';" />
<title>${safeTitle} — ${pageTitle}</title>
<style>
  html,body{margin:0;height:100%;background:#0f172a;color:#e2e8f0;font-family:system-ui,sans-serif;overflow:hidden}
  body{display:flex;flex-direction:column}
  header{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px 10px;background:#1e293b;border-bottom:1px solid #334155}
  header strong{margin-right:6px}
  button,input{font:inherit;font-size:14px}
  button{background:#334155;color:#f8fafc;border:1px solid #475569;border-radius:4px;padding:6px 10px;cursor:pointer;min-height:34px}
  button.active{background:#0284c7;border-color:#38bdf8}
  button.primary{background:#16a34a;border-color:#4ade80}
  input{background:#0f172a;color:#f8fafc;border:1px solid #475569;border-radius:4px;padding:6px 8px;min-height:20px}
  #help{flex-basis:100%;font-size:12px;color:#94a3b8}
  #stage{position:relative;width:100%;flex:1;min-height:0;overflow:hidden;touch-action:none}
  #wrap{position:absolute;inset:0;transform-origin:0 0;-webkit-user-select:none;user-select:none}
  svg{width:100%;height:100%;display:block}
  #overlay{position:absolute;inset:0;pointer-events:none}
  #noteBox{position:absolute;display:none;flex-wrap:wrap;gap:4px;max-width:calc(100% - 16px);box-sizing:border-box;background:#1e293b;border:1px solid #38bdf8;border-radius:6px;padding:6px;z-index:5}
  #noteBox input{flex:1 1 140px;min-width:0}
  #noteBox.open{display:flex}
  #zoomBtns{position:absolute;right:10px;bottom:10px;display:flex;flex-direction:column;gap:6px;z-index:4}
</style>
</head>
<body>
<header>
  <strong>${safeTitle}</strong>
  <button id="btnPan" class="active"></button>
  <button id="btnDraw"></button>
  <button id="btnNote"></button>
  <button id="btnUndo"></button>
  <input id="author" maxlength="60" autocomplete="name" />
  <button id="btnExport" class="primary"></button>
  <span id="help"></span>
</header>
<div id="stage">
  <div id="wrap">${svg}</div>
  <canvas id="overlay"></canvas>
  <div id="noteBox"><input id="noteText" maxlength="500" /><button id="noteOk"></button><button id="noteCancel"></button></div>
  <div id="zoomBtns"><button id="zoomIn" aria-label="Zoom in">+</button><button id="zoomOut" aria-label="Zoom out">−</button></div>
</div>
<script>
(function(){
  var CFG=${jsonForScript(cfg)};
  var lang=CFG.lang||((navigator.language||'en').slice(0,2)).toLowerCase();
  if(lang==='nb'||lang==='nn')lang='no';
  var T=CFG.texts[lang]||CFG.texts.en;
  document.documentElement.lang=CFG.texts[lang]?lang:'en';
  document.title=CFG.drawingName+' — '+T.title;
  var $=function(id){return document.getElementById(id);};
  $('btnPan').textContent=T.pan; $('btnDraw').textContent=T.pen; $('btnNote').textContent=T.note; $('btnUndo').textContent=T.undo;
  $('btnExport').textContent=T.save; $('author').placeholder=T.name; $('author').setAttribute('aria-label',T.name);
  $('noteText').placeholder=T.notePrompt; $('noteOk').textContent=T.ok; $('noteCancel').textContent=T.cancel; $('help').textContent=T.help;
  $('noteText').setAttribute('aria-label',T.notePrompt);
  $('zoomIn').setAttribute('aria-label',T.zoomIn); $('zoomOut').setAttribute('aria-label',T.zoomOut);
  var mode='pan', scale=1, tx=0, ty=0, notes=[], strokes=[], history=[], cur=null, pendingNote=null;
  var wrap=$('wrap'), stage=$('stage'), cv=$('overlay'), ctx=cv.getContext('2d');
  var svgEl=wrap.querySelector('svg');
  function clientToCad(cx,cy){
    if(svgEl&&svgEl.getScreenCTM){
      var ctm=svgEl.getScreenCTM();
      if(ctm){
        var p=svgEl.createSVGPoint(); p.x=cx; p.y=cy;
        var sp=p.matrixTransform(ctm.inverse());
        return {x:sp.x, y:-sp.y};
      }
    }
    var r=stage.getBoundingClientRect();
    return {x:(cx-r.left-tx)/scale, y:-(cy-r.top-ty)/scale};
  }
  function cadToOverlay(pt){
    var r=stage.getBoundingClientRect();
    if(svgEl&&svgEl.getScreenCTM){
      var ctm=svgEl.getScreenCTM();
      if(ctm){
        var p=svgEl.createSVGPoint(); p.x=pt.x; p.y=-pt.y;
        var sp=p.matrixTransform(ctm);
        return {x:sp.x-r.left, y:sp.y-r.top};
      }
    }
    return {x:pt.x*scale+tx, y:-pt.y*scale+ty};
  }
  function resize(){cv.width=stage.clientWidth;cv.height=stage.clientHeight;redraw();}
  function redraw(){
    wrap.style.transform='translate('+tx+'px,'+ty+'px) scale('+scale+')';
    ctx.clearRect(0,0,cv.width,cv.height);
    ctx.strokeStyle='${MARKUP_RED}'; ctx.lineWidth=2;
    strokes.forEach(function(s){ctx.beginPath();s.points.forEach(function(pt,i){var o=cadToOverlay(pt);i?ctx.lineTo(o.x,o.y):ctx.moveTo(o.x,o.y);});ctx.stroke();});
    ctx.fillStyle='#facc15'; ctx.font='14px sans-serif';
    notes.forEach(function(n){var o=cadToOverlay(n);ctx.fillText('● '+n.text, o.x, o.y);});
  }
  function zoomAt(f,cx,cy){
    var r=stage.getBoundingClientRect(); var px=cx-r.left, py=cy-r.top;
    var ns=Math.max(0.1,Math.min(40,scale*f)); f=ns/scale;
    tx=px-(px-tx)*f; ty=py-(py-ty)*f; scale=ns; redraw();
  }
  function setMode(m){mode=m;closeNote();['Pan','Draw','Note'].forEach(function(k){$('btn'+k).className=(m===k.toLowerCase()?'active':'');});}
  function openNote(cx,cy,wpt){
    var r=stage.getBoundingClientRect(); pendingNote=wpt;
    var box=$('noteBox'); box.className='open';
    box.style.left=Math.max(8,Math.min(cx-r.left,r.width-box.offsetWidth-8))+'px';
    box.style.top=Math.max(8,Math.min(cy-r.top-20,r.height-box.offsetHeight-8))+'px';
    $('noteText').value=''; $('noteText').focus();
  }
  function closeNote(){pendingNote=null;$('noteBox').className='';}
  function commitNote(){
    var t=$('noteText').value.trim();
    if(t&&pendingNote){notes.push({x:pendingNote.x,y:pendingNote.y,text:t});history.push('n');redraw();}
    closeNote();
  }
  $('noteOk').onclick=commitNote; $('noteCancel').onclick=closeNote;
  $('noteText').onkeydown=function(e){if(e.key==='Enter'){e.preventDefault();commitNote();}else if(e.key==='Escape'){closeNote();}};
  $('btnPan').onclick=function(){setMode('pan');};
  $('btnDraw').onclick=function(){setMode('draw');};
  $('btnNote').onclick=function(){setMode('note');};
  $('btnUndo').onclick=function(){var k=history.pop();if(k==='s')strokes.pop();else if(k==='n')notes.pop();redraw();};
  $('zoomIn').onclick=function(){var r=stage.getBoundingClientRect();zoomAt(1.25,r.left+r.width/2,r.top+r.height/2);};
  $('zoomOut').onclick=function(){var r=stage.getBoundingClientRect();zoomAt(0.8,r.left+r.width/2,r.top+r.height/2);};
  try{var saved=localStorage.getItem('desk2d-review-author');if(saved)$('author').value=saved;}catch(e){}
  $('btnExport').onclick=function(){
    if(pendingNote)commitNote();
    var author=$('author').value.trim();
    try{localStorage.setItem('desk2d-review-author',author);}catch(e){}
    var data={format:'Desk2D-Redlines',version:1,coordSpace:'cad-world-v1',drawingId:CFG.drawingId,drawingName:CFG.drawingName,author:author||'Reviewer',createdAt:new Date().toISOString(),notes:notes,strokes:strokes};
    var clean=function(s){return String(s).replace(/[^A-Za-z0-9_-]+/g,'_').replace(/^_+|_+$/g,'');};
    var file=(clean(CFG.drawingName)||'drawing')+'_redlines_'+(clean(author)||'reviewer')+'_'+data.createdAt.replace('T','_').replace(/[:.]/g,'-')+'.json';
    var a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    a.download=file; a.click();
    $('help').textContent=T.saved+' ('+file+')';
  };
  stage.onwheel=function(e){e.preventDefault();zoomAt(e.deltaY<0?1.12:0.89,e.clientX,e.clientY);};
  var dragging=false, lx=0, ly=0;
  stage.onpointerdown=function(e){
    if(e.target&&e.target.closest&&(e.target.closest('#noteBox')||e.target.closest('#zoomBtns')))return;
    e.preventDefault();
    var selection=window.getSelection();
    if(selection&&!selection.isCollapsed)selection.removeAllRanges();
    var wpt=clientToCad(e.clientX,e.clientY);
    if(mode==='note'){openNote(e.clientX,e.clientY,wpt);return;}
    dragging=true; lx=e.clientX; ly=e.clientY;
    if(stage.setPointerCapture){try{stage.setPointerCapture(e.pointerId);}catch(err){}}
    if(mode==='draw'){cur={points:[wpt],color:'${MARKUP_RED}'};strokes.push(cur);history.push('s');}
  };
  stage.onpointermove=function(e){
    if(!dragging)return;
    if(mode==='pan'){tx+=e.clientX-lx;ty+=e.clientY-ly;lx=e.clientX;ly=e.clientY;redraw();}
    else if(mode==='draw'&&cur){cur.points.push(clientToCad(e.clientX,e.clientY));redraw();}
  };
  stage.onpointerup=function(){dragging=false;cur=null;};
  stage.onpointercancel=stage.onpointerup;
  window.onresize=resize; resize();
})();
</script>
</body>
</html>`;
}

export interface RedlineImportResult {
  doc: CadDocument;
  trace: TraceOverlay | null;
  importedCount: number;
  error?: string;
  /** True when the file says it was made for a different drawing than `doc`. */
  drawingMismatch?: boolean;
  /** Drawing name recorded in the file (when present). */
  sourceDrawingName?: string;
  /** The file has another drawing id but the same drawing name (e.g. the drawing was re-imported, or another copy). */
  sameNameOtherId?: boolean;
  /** Same drawing id but another drawing name — e.g. a "Save As" revision that kept the id of the original. */
  sameIdOtherName?: boolean;
  /** Strokes/notes in the file that could not be used (damaged or empty) and were left out. */
  skipped?: number;
}

/**
 * Import a reviewer's redline JSON as a new TRACE comment layer. The layer is NOT activated, so the user's
 * next stroke never lands in the client's layer (pass `{ activate: true }` to opt in).
 */
export function importRedlinesToTrace(
  doc: CadDocument,
  redlineJson: string,
  traceName = 'Client Redlines',
  opts: { activate?: boolean } = {},
): RedlineImportResult {
  if (typeof redlineJson !== 'string' || redlineJson.length > 5_000_000) {
    return { doc, trace: null, importedCount: 0, error: 'The file is larger than 5 MB.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(redlineJson);
  } catch {
    return { doc, trace: null, importedCount: 0, error: 'The file is not valid JSON (it may be damaged or not a markup file).' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { doc, trace: null, importedCount: 0, error: 'The file does not contain a markup object.' };
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.format !== 'Desk2D-Redlines' || rec.version !== 1) {
    return { doc, trace: null, importedCount: 0, error: 'This is not a Desk2D markup file (Desk2D-Redlines version 1). Use the file saved from the review page.' };
  }
  if (rec.strokes !== undefined && !Array.isArray(rec.strokes)) {
    return { doc, trace: null, importedCount: 0, error: 'The drawn lines in the file are damaged.' };
  }
  if (rec.notes !== undefined && !Array.isArray(rec.notes)) {
    return { doc, trace: null, importedCount: 0, error: 'The notes in the file are damaged.' };
  }

  const base = makeBaseProps(doc);
  const traceEntities: CadEntity[] = [];
  const rawStrokes = Array.isArray(rec.strokes) ? rec.strokes.slice(0, 2000) : [];
  const rawNotes = Array.isArray(rec.notes) ? rec.notes.slice(0, 2000) : [];

  let skipped = 0;
  for (const s of rawStrokes) {
    if (!s || typeof s !== 'object' || !Array.isArray((s as Record<string, unknown>).points)) { skipped++; continue; }
    const pts = ((s as Record<string, unknown>).points as unknown[])
      .slice(0, 5000)
      .filter((p): p is Point2D => Boolean(p && typeof p === 'object' && typeof (p as Point2D).x === 'number' && typeof (p as Point2D).y === 'number' && Number.isFinite((p as Point2D).x) && Number.isFinite((p as Point2D).y)));
    if (pts.length >= 2) {
      traceEntities.push({
        ...base,
        id: createId(),
        color: MARKUP_RED,
        type: 'polyline',
        closed: false,
        vertices: pts.map((p) => ({ x: p.x, y: p.y })),
      });
    } else skipped++;
  }
  for (const n of rawNotes) {
    if (!n || typeof n !== 'object') { skipped++; continue; }
    const nr = n as Record<string, unknown>;
    if (typeof nr.x !== 'number' || typeof nr.y !== 'number' || !Number.isFinite(nr.x) || !Number.isFinite(nr.y) || typeof nr.text !== 'string' || !nr.text.trim()) {
      skipped++;
      continue;
    }
    traceEntities.push({
      ...base,
      id: createId(),
      color: '#facc15',
      type: 'text',
      position: pt(nr.x, nr.y),
      text: nr.text.slice(0, 500),
      height: doc.settings.textHeight || 10,
      rotation: 0,
      align: 'left',
    });
  }

  skipped += Math.max(0, (Array.isArray(rec.strokes) ? rec.strokes.length : 0) - rawStrokes.length) + Math.max(0, (Array.isArray(rec.notes) ? rec.notes.length : 0) - rawNotes.length);
  if (traceEntities.length === 0) {
    return {
      doc,
      trace: null,
      importedCount: 0,
      error: skipped > 0
        ? `None of the ${skipped} comment(s) in the file could be used (they are empty or damaged). Ask the reviewer to save the comments again.`
        : 'The file contains no comments — the reviewer saved before drawing or writing anything.',
    };
  }
  const author = typeof rec.author === 'string' && rec.author.trim() ? rec.author.trim().slice(0, 80) : 'Reviewer';
  const trace: TraceOverlay = {
    id: createId(),
    name: traceName.slice(0, 120),
    author,
    createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : new Date().toISOString(),
    visible: true,
    entities: traceEntities,
  };
  const fileDrawingId = typeof rec.drawingId === 'string' ? rec.drawingId : '';
  const myId = doc.id.replace(/[^a-zA-Z0-9_-]/g, '');
  const fileDrawingName = typeof rec.drawingName === 'string' ? rec.drawingName : '';
  // A different drawing id is always confirmed by the user. With the same name it may be the same drawing
  // re-imported (new internal id) or just another drawing with that name — the dialog says which case it is.
  // Same id but another name (a Save As revision keeps the id) is confirmed as well.
  const idDiffers = Boolean(fileDrawingId) && fileDrawingId !== myId;
  const sameIdOtherName = Boolean(fileDrawingId) && !idDiffers && Boolean(fileDrawingName) && fileDrawingName !== doc.name;
  // No id at all (old or hand-made file) but another drawing name: the generic "made for another drawing" question.
  const noIdOtherName = !fileDrawingId && Boolean(fileDrawingName) && fileDrawingName !== doc.name;
  const drawingMismatch = idDiffers || sameIdOtherName || noIdOtherName;
  const sameNameOtherId = idDiffers && Boolean(fileDrawingName) && fileDrawingName === doc.name;

  return {
    doc: { ...doc, traces: [...(doc.traces ?? []), trace], ...(opts.activate ? { activeTraceId: trace.id } : {}) },
    trace,
    importedCount: traceEntities.length,
    ...(drawingMismatch ? { drawingMismatch } : {}),
    ...(sameNameOtherId ? { sameNameOtherId } : {}),
    ...(sameIdOtherName ? { sameIdOtherName } : {}),
    ...(skipped > 0 ? { skipped } : {}),
    ...(typeof rec.drawingName === 'string' ? { sourceDrawingName: rec.drawingName.slice(0, 200) } : {}),
  };
}
