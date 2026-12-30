import { DISPLAY_WARNING } from '@export/svgDisplay';
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { FillChoice, preferredFill, rememberFill } from './FillChoice';
import { cutOutlines, hasUnstrokedFills, type FillMode } from '@export/cutOutlines';
import type { CadUnit } from '@core/index';
import { readVectorSvg } from '@export/vectorImportWorker';
import type { FillCounts } from '@export/solidImport';
import { importSvgToCadDocument, type SvgImportResult } from '@export/svgImporter';
import { SOLID_SUMMARY, SVG_SKIPPED_LABELS, svgImportedTemplate, SVG_SUMMARY_NOT_IMPORTED, SVG_SUMMARY_TEXTS } from '@export/svgImportLabels';
import { useUiI18n } from './UiLanguageContext';

/** What the user chose for one SVG file: the dpi for files without a physical size and a uniform scale factor. */
export interface SvgImportChoice {
  paint: FillMode;
  dpi: number;
  scaleFactor: number;
  base?: SvgImportResult;
}

export function applySvgPaint(res: SvgImportResult, mode: FillMode): SvgImportResult {
  const doc = cutOutlines(res.doc, mode);
  return { ...res, doc, entityCount: doc.entities.length, fillCount: mode === 'outlines' ? 0 : res.fillCount };
}

export function svgLimitMessage(
  limit: NonNullable<SvgImportResult['limit']>,
  fmt: (template: string, vars: Record<string, number>) => string,
): string {
  if (limit.kind === 'path work' || limit.kind === 'path commands' || limit.kind === 'vertices') {
    return fmt('The SVG paths are too complex to import together. Simplify the paths or split the file and try again.', {});
  }
  return limit.kind === 'elements'
    ? fmt('The SVG exceeds {limit} elements. Groups and repeated copies also count. Split the file and try again.', { limit: limit.max })
    : fmt('The drawing exceeds {limit} objects. Export fewer layers or split the drawing.', { limit: limit.max });
}

interface Question {
  text: string;
  name: string;
  base: SvgImportResult;
  targetUnits: CadUnit;
  resolve: (choice: SvgImportChoice | null) => void;
}

/** Common screen resolutions of drawing programs; 96 is the CSS/SVG standard. */
export const SVG_DPI_CHOICES = [72, 90, 96, 150, 300] as const;
const UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/**
 * svg-import-kurver-01: before an SVG is placed, show its size in mm and let the user type the width (or pick the
 * dpi when the file does not state its own size). Small card like the DXF open question, Enter imports, Esc cancels.
 */
export function useSvgImportDialog() {
  const [queue, setQueue] = useState<Question[]>([]);
  const askSvgSize = useCallback(async (name: string, text: string, targetUnits: CadUnit) => {
    const base = await readVectorSvg(text, name.replace(/\.svg$/i, ''), { targetUnits: 'mm', dpi: 96 });
    return new Promise<SvgImportChoice | null>((resolve) => {
      setQueue((current) => [...current, { name, text, base, targetUnits, resolve }]);
    });
  }, []);
  const question = queue[0];
  const finish = (choice: SvgImportChoice | null) => {
    setQueue((current) => current.filter((item) => item !== question));
    question.resolve(choice);
  };
  return {
    askSvgSize,
    svgDialog: question && <SvgImportDialog key={question.name + queue.length} question={question} finish={finish} />,
  };
}

/** Parse a typed number with a dot or a comma as the decimal mark. */
export function parseTypedNumber(raw: string): number {
  const s = raw.trim().replace(/\s+/g, '').replace(',', '.');
  return /^[+]?(?:\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : NaN;
}

/** What the user types: the width, the height when the width is 0 (only vertical lines), nothing when there is no
 * size to scale (a lone point or text) or nothing to import at all. */
export type SvgSizeMode = 'width' | 'height' | 'fixed' | 'empty';

export function svgSizeMode(res: Pick<SvgImportResult, 'sizeMm' | 'entityCount'>): SvgSizeMode {
  if (res.entityCount === 0) return 'empty';
  const { width, height } = res.sizeMm;
  const big = Math.max(width, height);
  if (!(big > 0)) return 'fixed';
  return width > big * 1e-9 ? 'width' : 'height';
}

/**
 * Scale factor for the typed size. Exactly 1 while the field still holds the size the file or the dpi choice put
 * there (not edited, or typed back as shown), so the 2 decimals shown never round the file's own size. NaN when the
 * text is not a size greater than 0.
 */
export function svgScaleFactor(naturalMm: number, text: string, shown: string, edited: boolean): number {
  const typed = parseTypedNumber(text);
  if (!edited || (typed === parseTypedNumber(shown) && Number.isFinite(typed))) return naturalMm > 0 ? 1 : NaN;
  return Number.isFinite(typed) && typed > 0 && naturalMm > 0 ? typed / naturalMm : NaN;
}

/** Natural size in mm at a given dpi, matching importSvgToCadDocument even for mixed physical + px/unitless files. */
export function svgNaturalSizeAtDpi(
  text: string,
  name: string,
  base: Pick<SvgImportResult, 'physical' | 'sizeMm'>,
  dpi: number,
  cache?: Map<number, { width: number; height: number }>,
): { width: number; height: number } {
  if (base.physical || dpi === 96) return base.sizeMm;
  let cached = cache?.get(dpi);
  if (!cached) {
    cached = importSvgToCadDocument(text, name, { targetUnits: 'mm', dpi }).sizeMm;
    cache?.set(dpi, cached);
  }
  return cached;
}

function SvgImportDialog({ question, finish }: { question: Question; finish: (c: SvgImportChoice | null) => void }) {
  const { tr, trFmt } = useUiI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // One import at 96 dpi gives the geometry size; without a physical size it scales with 96 / dpi.
  const { base } = question;
  const showPaint = React.useMemo(() => hasUnstrokedFills(base.doc), [base.doc]);
  const [paint, changePaint] = useState(() => preferredFill(false));
  const dpiSizes = React.useMemo(() => new Map<number, { width: number; height: number }>([[96, base.sizeMm]]), [base]);
  const mode = svgSizeMode(base);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    if (fieldRef.current) fieldRef.current.select();
    else closeRef.current?.focus();
    return () => dialog.close();
  }, [question]);

  const [dpi, setDpi] = useState(96);
  const natural = (d: number) => svgNaturalSizeAtDpi(question.text, question.name, base, d, dpiSizes);
  const naturalOf = (d: number) => (mode === 'height' ? natural(d).height : natural(d).width);
  // No thousands separator: the field must read back what it shows.
  const nf = (v: number, digits = 2) => v.toLocaleString(tr('en-US'), { maximumFractionDigits: digits, useGrouping: false });
  const [field, setField] = useState(() => ({ text: nf(naturalOf(96)), shown: nf(naturalOf(96)), edited: false }));
  const nat = natural(dpi);
  const factor = mode === 'fixed' ? 1 : svgScaleFactor(naturalOf(dpi), field.text, field.shown, field.edited);
  const valid = mode !== 'empty' && Number.isFinite(factor);
  const widthMm = nat.width * factor;
  const heightMm = nat.height * factor;
  const unit = question.targetUnits;

  const submit = () => {
    if (!valid) return;
    if (showPaint) rememberFill(paint, false);
    finish({ paint: showPaint ? paint : 'fills', dpi, scaleFactor: factor, base: unit === 'mm' && factor === 1 && dpi === 96 ? base : undefined });
  };

  const source = base.limit ? svgLimitMessage(base.limit, trFmt) : mode === 'empty'
    ? base.warnings.includes(DISPLAY_WARNING)
      ? tr('Desk2D cannot tell which shapes the CSS shows. Save a copy with only the visible shapes and import it again.')
      : tr('The file has nothing Desk2D can import: no lines, curves, shapes or text.')
    : base.physical
      ? tr('The file states its own size, so it comes in at that size.')
      : mode === 'height'
        ? tr('The file has no physical size. 96 dpi is the standard; choose another dpi or type the height you want.')
        : tr('The file has no physical size. 96 dpi is the standard; choose another dpi or type the width you want.');

  return (
    <dialog ref={ref} className="modal-card confirm-dialog-card svg-import-dialog" data-testid="svg-import-dialog"
      aria-labelledby="svg-import-title" aria-describedby="svg-import-description"
      onCancel={(event) => { event.preventDefault(); finish(null); }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if ((event.ctrlKey || event.metaKey) && ['n', 'w', 's', 'o'].includes(event.key?.toLowerCase())) event.preventDefault();
      }}>
      <form method="dialog" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <div className="modal-header"><h3 id="svg-import-title">{tr('Import SVG')}</h3></div>
        <div className="modal-body confirm-dialog-body" id="svg-import-description">
          <strong><bdi>{question.name}</bdi></strong>
          <p className="confirm-dialog-message" data-testid="svg-import-source">{source}</p>
          {showPaint && <FillChoice mode={paint} change={changePaint} />}
          {mode === 'empty' && svgImportHasLosses(base) && (
            <p className="confirm-dialog-message">{svgImportSummary(base, tr, trFmt, tr('en-US')).slice(1).join(' ')}</p>
          )}
          {mode === 'fixed' && (
            <p className="confirm-dialog-message">{tr('The objects have no size to scale (only points or text), so they come in as they are.')}</p>
          )}
          {mode !== 'empty' && (
            <div className="svg-import-fields">
              {(mode === 'width' || mode === 'height') && (
                <label>
                  {mode === 'height' ? tr('Height (mm)') : tr('Width (mm)')}
                  <input ref={fieldRef} type="text" inputMode="decimal" data-testid={mode === 'height' ? 'svg-import-height' : 'svg-import-width'}
                    value={field.text} aria-invalid={!valid} aria-describedby="svg-import-size"
                    onChange={(e) => { const text = e.target.value; setField((f) => ({ ...f, text, edited: true })); }} />
                </label>
              )}
              {!base.physical && (
                <label>
                  {tr('Resolution (dpi)')}
                  <select data-testid="svg-import-dpi" value={dpi}
                    onChange={(e) => {
                      const d = Number(e.target.value);
                      setDpi(d);
                      const shown = nf(naturalOf(d));
                      setField({ text: shown, shown, edited: false });
                    }}>
                    {SVG_DPI_CHOICES.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}
          {mode !== 'empty' && (
            <p className="confirm-dialog-detail" id="svg-import-size" data-testid="svg-import-size" aria-live="polite">
              {valid
                ? trFmt('Size: {width} × {height} mm', { width: nf(widthMm), height: nf(heightMm) })
                : tr(mode === 'height' ? 'Enter a height greater than 0.' : 'Enter a width greater than 0.')}
              {valid && unit !== 'mm' && (
                <>
                  <br />
                  {trFmt('In this drawing: {width} × {height} {unit}', {
                    width: nf(widthMm / UNIT_TO_MM[unit], 4), height: nf(heightMm / UNIT_TO_MM[unit], 4), unit,
                  })}
                </>
              )}
            </p>
          )}
        </div>
        <div className="modal-footer confirm-dialog-footer">
          <button ref={closeRef} type="button" className="mini-btn" data-testid="svg-import-cancel" onClick={() => finish(null)}>
            {mode === 'empty' ? tr('Close') : tr('Cancel')}
          </button>
          {mode !== 'empty' && (
            <button type="submit" className="mini-btn primary-btn" data-testid="svg-import-ok" disabled={!valid}>{tr('Import')}</button>
          )}
        </div>
      </form>
    </dialog>
  );
}

/** Lines that tell what an SVG import did not bring in (or changed), in the UI language. */
export function svgImportSummary(
  res: Pick<SvgImportResult, 'skipped' | 'textCount' | 'entityCount' | 'sizeMm' | 'fillCount'>,
  tr: (text: string) => string,
  trFmt: (template: string, vars: Record<string, string | number>) => string,
  locale: string,
): string[] {
  const nf = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 2, useGrouping: false });
  const list = SVG_SKIPPED_LABELS.filter(([key]) => res.skipped[key] > 0).map(([key, label]) => `${tr(label)}: ${res.skipped[key]}`);
  const lines = [trFmt(svgImportedTemplate(res.entityCount), {
    count: res.entityCount, width: nf(res.sizeMm.width), height: nf(res.sizeMm.height),
  })];
  if (res.fillCount || res.skipped.fills || res.skipped.backgrounds || res.skipped.gradients || res.skipped.glyphs) {
    lines.push(trFmt(SOLID_SUMMARY, { count: res.fillCount }));
  }
  if (list.length > 0) lines.push(trFmt(SVG_SUMMARY_NOT_IMPORTED, { list: list.join(', ') }));
  if (res.textCount > 0) lines.push(trFmt(SVG_SUMMARY_TEXTS, { count: res.textCount }));
  return lines;
}

/** True when the import left something out that the user should hear about. */
export function svgImportHasLosses(res: Pick<SvgImportResult, 'skipped' | 'textCount'>): boolean {
  return Object.values(res.skipped).some((n) => n > 0) || res.textCount > 0;
}

export function pdfFillSummary(
  counts: FillCounts,
  tr: (text: string) => string,
  fmt: (template: string, vars: Record<string, string | number>) => string,
): string[] {
  const skipped = { ...counts, fills: counts.skipped };
  const list = SVG_SKIPPED_LABELS.flatMap(([key, label]) => {
    const n = skipped[key as keyof typeof skipped];
    return n > 0 ? [`${tr(label)}: ${n}`] : [];
  });
  const lines = counts.imported || list.length ? [fmt(SOLID_SUMMARY, { count: counts.imported })] : [];
  if (list.length) lines.push(fmt(SVG_SUMMARY_NOT_IMPORTED, { list: list.join(', ') }));
  return lines;
}
