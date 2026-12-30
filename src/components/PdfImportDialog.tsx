import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CadUnit } from '@core/index';
import {
  detectPdfPageScale,
  PDF_IMPORT_ALL_PAGES_LIMIT,
  type PdfImportInspection,
  type PdfScaleGuess,
} from '@export/pdfImporter';
import { parseTypedNumber } from './SvgImportDialog';
import { useUiI18n } from './UiLanguageContext';
import { vectorImportGuidance, vectorImportReason } from './DrawingOpenNotice';

/** What the user chose for one PDF: the pages (numbered from 1) and the drawing scale 1:N. */
export interface PdfImportChoice {
  pages: number[];
  scaleFactor: number;
}

/** What the window learnt about the chosen page(s): the stated scale and whether there is anything to import. */
export type PdfPageReading = PdfScaleGuess & { vectorCount: number; textCount: number };

interface Question {
  name: string;
  bytes: Uint8Array;
  info: PdfImportInspection;
  /** The reading of page 1, made before the window opens, so its suggested scale is there from the start. */
  first: PdfPageReading | { error: string };
  targetUnits: CadUnit;
  resolve: (choice: PdfImportChoice | null) => void;
}

const UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
/** The scales offered in the list. Any other 1:N is typed under "Other scale". */
export const PDF_SCALE_CHOICES = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000] as const;
const ALL = 'all';
const OTHER = 'other';

/** Read one page or all pages, and say what they hold. Errors are kept, so the window can say them. */
export async function readPdfPages(bytes: Uint8Array, pages: number[]): Promise<PdfPageReading | { error: string }> {
  try {
    return await detectPdfPageScale(bytes, pages);
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/** "1:50", "1:2.5" (with the UI's decimal mark). */
export function formatScale(n: number, locale = 'en-US'): string {
  return `1:${n.toLocaleString(locale, { maximumFractionDigits: 4, useGrouping: false })}`;
}

/**
 * pdf-import-side-01: before a PDF is opened, ask which page (or all pages side by side) and which drawing scale.
 * Same small card as the SVG size question: Enter imports, Esc cancels. A scale found in the PDF is suggested with a
 * note to check a known length; several scales or an unclear one require an explicit choice.
 */
export function usePdfImportDialog() {
  const [queue, setQueue] = useState<Question[]>([]);
  const askPdfImport = useCallback((q: Omit<Question, 'resolve'>) =>
    new Promise<PdfImportChoice | null>((resolve) => {
      setQueue((current) => [...current, { ...q, resolve }]);
    }), []);
  const question = queue[0];
  const finish = (choice: PdfImportChoice | null) => {
    setQueue((current) => current.filter((item) => item !== question));
    question.resolve(choice);
  };
  return {
    askPdfImport,
    pdfDialog: question && <PdfImportDialog key={question.name + queue.length} question={question} finish={finish} />,
  };
}

function PdfImportDialog({ question, finish }: { question: Question; finish: (c: PdfImportChoice | null) => void }) {
  const { tr, trFmt, lang } = useUiI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const pageRef = useRef<HTMLSelectElement>(null);
  const scaleRef = useRef<HTMLSelectElement>(null);
  const customRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const { info } = question;
  const locale = tr('en-US');
  const nf = (v: number, digits = 2) => v.toLocaleString(locale, { maximumFractionDigits: digits, useGrouping: false });
  const allowAll = info.pageCount > 1 && info.pageCount <= PDF_IMPORT_ALL_PAGES_LIMIT;

  const [pageChoice, setPageChoice] = useState<string>('1');
  const pages = pageChoice === ALL ? info.pages.map((_, i) => i + 1) : [Number(pageChoice)];
  const readings = useRef(new Map<string, PdfPageReading | { error: string }>([['1', question.first]]));
  const [reading, setReading] = useState<PdfPageReading | { error: string } | null>(question.first);
  // The scale the user picked by hand; until then the scale follows what the chosen page states.
  const [scale, setScale] = useState<{ choice: string; custom: string; touched: boolean }>(() => scaleState(question.first));

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    (pageRef.current ?? scaleRef.current ?? closeRef.current)?.focus();
    return () => dialog.close();
  }, [question]);

  useEffect(() => {
    const key = pageChoice;
    const known = readings.current.get(key);
    if (known) {
      setReading(known);
      setScale(scaleState(known));
      return;
    }
    setReading(null);
    let live = true;
    void readPdfPages(question.bytes, key === ALL ? info.pages.map((_, i) => i + 1) : [Number(key)]).then((r) => {
      readings.current.set(key, r);
      if (!live) return;
      setReading(r);
      if (!('error' in r)) setScale((s) => (s.touched ? s : scaleState(r)));
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read only when the page choice changes
  }, [pageChoice]);

  const factor = scale.choice === OTHER ? parseTypedNumber(scale.custom) : Number(scale.choice);
  const validScale = Number.isFinite(factor) && factor > 0 && factor <= 1e6;
  const empty = reading !== null && !('error' in reading) && reading.vectorCount + reading.textCount === 0;
  const canImport = reading !== null && !('error' in reading) && !empty && validScale;
  const submit = () => {
    if (canImport) finish({ pages, scaleFactor: factor });
  };

  // Paper size of what is imported (pages side by side as the import lays them out), times the scale.
  const paper = pages.reduce((acc, n, i) => {
    const p = info.pages[n - 1];
    return { width: acc.width + p.width + (i > 0 ? info.pages[pages[i - 1] - 1].width * 0.1 : 0), height: Math.max(acc.height, p.height) };
  }, { width: 0, height: 0 });
  const unit = question.targetUnits;
  const found = reading && !('error' in reading) ? reading.found.map((n) => formatScale(n, locale)).join(', ') : '';
  const limit = reading && 'error' in reading && vectorImportReason(reading.error);
  const scaleNote = reading === null
    ? tr('Reading the page…')
    : limit ? vectorImportGuidance(limit, lang)
    : 'error' in reading
      ? trFmt('This page could not be read: {error}', { error: reading.error })
      : empty
        ? tr('This page has no lines or text that Desk2D can import. A scanned page is a picture: save it as PNG or JPG and attach it with Image Underlay (IMAGEATTACH).')
        : reading.status === 'found'
          ? trFmt('The PDF says {scale}. Check a known length after the import.', { scale: found })
          : needsChoice(reading)
            ? trFmt('Drawing scale uncertain ({list}). Choose a scale and check a known length after import.', { list: found })
            : tr('No scale found in the PDF, so 1:1 (paper size) is suggested.');

  return (
    <dialog ref={ref} className="modal-card confirm-dialog-card svg-import-dialog pdf-import-dialog" data-testid="pdf-import-dialog"
      aria-labelledby="pdf-import-title" aria-describedby="pdf-import-description"
      onCancel={(event) => { event.preventDefault(); finish(null); }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if ((event.ctrlKey || event.metaKey) && ['n', 'w', 's', 'o'].includes(event.key?.toLowerCase())) event.preventDefault();
        // Enter imports from the page and scale lists too (a form only submits on Enter from a text field).
        if (event.key === 'Enter' && !event.nativeEvent.isComposing && (event.target as HTMLElement).tagName === 'SELECT') {
          event.preventDefault();
          submit();
        }
      }}>
      <form method="dialog" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <div className="modal-header"><h3 id="pdf-import-title">{tr('Import PDF')}</h3></div>
        <div className="modal-body confirm-dialog-body" id="pdf-import-description">
          <strong><bdi>{question.name}</bdi></strong>
          {info.pageCount === 1 && (
            <p className="confirm-dialog-message" data-testid="pdf-import-one-page">
              {trFmt('1 page ({width} × {height} mm)', { width: nf(info.pages[0].width, 1), height: nf(info.pages[0].height, 1) })}
            </p>
          )}
          {info.pageCount > PDF_IMPORT_ALL_PAGES_LIMIT && (
            <p className="confirm-dialog-message" data-testid="pdf-import-many-pages">
              {trFmt('This PDF has {count} pages. Choose the page to import.', { count: info.pageCount })}
            </p>
          )}
          <div className="svg-import-fields">
            {info.pageCount > 1 && (
              <label>
                {tr('Page to import')}
                <select ref={pageRef} data-testid="pdf-import-page" value={pageChoice} onChange={(e) => {
                  setReading(null);
                  setPageChoice(e.target.value);
                  setScale((s) => ({ ...s, touched: false }));
                }}>
                  {info.pages.map((p, i) => (
                    <option key={i} value={String(i + 1)}>
                      {trFmt('Page {n} ({width} × {height} mm)', { n: i + 1, width: nf(p.width, 1), height: nf(p.height, 1) })}
                    </option>
                  ))}
                  {allowAll && <option value={ALL}>{tr('All pages side by side')}</option>}
                </select>
              </label>
            )}
            <label>
              {tr('Drawing scale')}
              <select ref={scaleRef} data-testid="pdf-import-scale" value={scale.choice}
                onChange={(e) => {
                  const choice = e.target.value;
                  setScale((s) => ({ choice, custom: choice === OTHER ? s.custom : '', touched: true }));
                  if (choice === OTHER) requestAnimationFrame(() => customRef.current?.select());
                }}>
                {scale.choice === '' && <option value="" disabled>{tr('Choose a scale…')}</option>}
                {PDF_SCALE_CHOICES.map((n) => <option key={n} value={String(n)}>{formatScale(n, locale)}</option>)}
                <option value={OTHER}>{tr('Other scale…')}</option>
              </select>
            </label>
            {scale.choice === OTHER && (
              <label>
                {tr('Scale 1 :')}
                <input ref={customRef} type="text" inputMode="decimal" data-testid="pdf-import-scale-custom" value={scale.custom}
                  aria-invalid={!validScale} aria-describedby="pdf-import-size"
                  onChange={(e) => { const custom = e.target.value; setScale((s) => ({ ...s, custom, touched: true })); }} />
              </label>
            )}
          </div>
          <p className={reading && !('error' in reading) && !empty && reading.status === 'found' ? 'confirm-dialog-message' : 'confirm-dialog-detail'}
            data-testid="pdf-import-scale-note" data-status={reading === null ? 'reading' : 'error' in reading ? 'error' : empty ? 'empty' : reading.status}
            aria-live="polite">
            {scaleNote}
          </p>
          {scale.choice !== '' && !empty && reading !== null && !('error' in reading) && (
            <p className="confirm-dialog-detail" id="pdf-import-size" data-testid="pdf-import-size" aria-live="polite">
              {validScale
                ? (unit === 'mm'
                  ? trFmt('Size in the drawing: {width} × {height} mm', { width: nf(paper.width * factor, 1), height: nf(paper.height * factor, 1) })
                  : trFmt('In this drawing: {width} × {height} {unit}', {
                    width: nf((paper.width * factor) / UNIT_TO_MM[unit], 4), height: nf((paper.height * factor) / UNIT_TO_MM[unit], 4), unit,
                  }))
                : tr('Enter a scale greater than 0, e.g. 50 for 1:50.')}
            </p>
          )}
        </div>
        <div className="modal-footer confirm-dialog-footer">
          <button ref={closeRef} type="button" className="mini-btn" data-testid="pdf-import-cancel" onClick={() => finish(null)}>
            {empty || (reading !== null && 'error' in reading && info.pageCount === 1) ? tr('Close') : tr('Cancel')}
          </button>
          {!empty && (
            <button type="submit" className="mini-btn primary-btn" data-testid="pdf-import-ok" disabled={!canImport}>{tr('Import')}</button>
          )}
        </div>
      </form>
    </dialog>
  );
}

function needsChoice(reading: Question['first']): boolean {
  return !('error' in reading) && (reading.status === 'several' || reading.status === 'uncertain');
}

function scaleState(reading: Question['first']) {
  if (needsChoice(reading)) return { choice: '', custom: '', touched: false };
  const n = 'error' in reading ? 1 : reading.suggestion;
  return (PDF_SCALE_CHOICES as readonly number[]).includes(n)
    ? { choice: String(n), custom: '', touched: false }
    : { choice: OTHER, custom: String(n), touched: false };
}
