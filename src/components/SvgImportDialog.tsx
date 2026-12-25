import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CadUnit } from '@core/index';
import { importSvgToCadDocument, type SvgImportResult } from '@export/svgImporter';
import { useUiI18n } from './UiLanguageContext';

/** What the user chose for one SVG file: the dpi for files without a physical size and a uniform scale factor. */
export interface SvgImportChoice {
  dpi: number;
  scaleFactor: number;
}

interface Question {
  name: string;
  text: string;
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
  const askSvgSize = useCallback((name: string, text: string, targetUnits: CadUnit) =>
    new Promise<SvgImportChoice | null>((resolve) => {
      setQueue((current) => [...current, { name, text, targetUnits, resolve }]);
    }), []);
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

function SvgImportDialog({ question, finish }: { question: Question; finish: (c: SvgImportChoice | null) => void }) {
  const { tr, trFmt } = useUiI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const widthRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    widthRef.current?.select();
    return () => dialog.close();
  }, [question]);

  // One import at 96 dpi gives the geometry size; without a physical size it scales with 96 / dpi.
  const base: SvgImportResult = useMemo(
    () => importSvgToCadDocument(question.text, question.name, { targetUnits: 'mm', dpi: 96 }),
    [question],
  );
  const [dpi, setDpi] = useState(96);
  const natural = (d: number) => {
    const f = base.physical ? 1 : 96 / d;
    return { width: base.sizeMm.width * f, height: base.sizeMm.height * f };
  };
  // No thousands separator: the width field must read back what it shows.
  const nf = (v: number, digits = 2) => v.toLocaleString(tr('en-US'), { maximumFractionDigits: digits, useGrouping: false });
  const [widthText, setWidthText] = useState(() => nf(natural(96).width));
  const nat = natural(dpi);
  const typed = parseTypedNumber(widthText);
  const valid = Number.isFinite(typed) && typed > 0 && nat.width > 0;
  const factor = valid ? typed / nat.width : 1;
  const heightMm = nat.height * factor;
  const unit = question.targetUnits;

  const submit = () => {
    if (valid) finish({ dpi, scaleFactor: factor });
  };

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
          <p className="confirm-dialog-message" data-testid="svg-import-source">
            {base.physical
              ? tr('The file states its own size, so it comes in at that size.')
              : tr('The file has no physical size. 96 dpi is the standard; choose another dpi or type the width you want.')}
          </p>
          <div className="svg-import-fields" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'end' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {tr('Width (mm)')}
              <input ref={widthRef} type="text" inputMode="decimal" data-testid="svg-import-width" value={widthText}
                aria-invalid={!valid} aria-describedby="svg-import-size"
                onChange={(e) => setWidthText(e.target.value)} style={{ width: 110 }} />
            </label>
            {!base.physical && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {tr('Resolution (dpi)')}
                <select data-testid="svg-import-dpi" value={dpi}
                  onChange={(e) => {
                    const d = Number(e.target.value);
                    setDpi(d);
                    setWidthText(nf(natural(d).width));
                  }}>
                  {SVG_DPI_CHOICES.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </label>
            )}
          </div>
          <p className="confirm-dialog-detail" id="svg-import-size" data-testid="svg-import-size" aria-live="polite">
            {valid
              ? trFmt('Size: {width} × {height} mm', { width: nf(typed), height: nf(heightMm) })
              : tr('Enter a width greater than 0.')}
            {valid && unit !== 'mm' && (
              <>
                <br />
                {trFmt('In this drawing: {width} × {height} {unit}', {
                  width: nf(typed / UNIT_TO_MM[unit], 4), height: nf(heightMm / UNIT_TO_MM[unit], 4), unit,
                })}
              </>
            )}
          </p>
        </div>
        <div className="modal-footer confirm-dialog-footer">
          <button type="button" className="mini-btn" data-testid="svg-import-cancel" onClick={() => finish(null)}>{tr('Cancel')}</button>
          <button type="submit" className="mini-btn primary-btn" data-testid="svg-import-ok" disabled={!valid}>{tr('Import')}</button>
        </div>
      </form>
    </dialog>
  );
}

/** Lines that tell what an SVG import did not bring in (or changed), in the UI language. */
export function svgImportSummary(
  res: Pick<SvgImportResult, 'skipped' | 'textCount' | 'entityCount' | 'sizeMm'>,
  tr: (text: string) => string,
  trFmt: (template: string, vars: Record<string, string | number>) => string,
  locale: string,
): string[] {
  const nf = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 2, useGrouping: false });
  const s = res.skipped;
  const items: Array<[number, string]> = [
    [s.fills, 'Fills (outline kept)'],
    [s.gradients, 'Gradients and patterns'],
    [s.images, 'Images'],
    [s.masks, 'Masks'],
    [s.clipPaths, 'Clip paths'],
    [s.textPaths, 'Text on a path'],
    [s.foreignObjects, 'Embedded web content'],
    [s.scripts, 'Scripts (never run)'],
    [s.externalRefs, 'Links to other files (not loaded)'],
  ];
  const list = items.filter(([n]) => n > 0).map(([n, label]) => `${tr(label)}: ${n}`);
  const lines = [trFmt('SVG imported: {count} objects, {width} × {height} mm.', {
    count: res.entityCount, width: nf(res.sizeMm.width), height: nf(res.sizeMm.height),
  })];
  if (list.length > 0) lines.push(trFmt('Not imported: {list}.', { list: list.join(', ') }));
  if (res.textCount > 0) lines.push(trFmt('Texts as single-line text (font not kept): {count}.', { count: res.textCount }));
  return lines;
}

/** True when the import left something out that the user should hear about. */
export function svgImportHasLosses(res: Pick<SvgImportResult, 'skipped' | 'textCount'>): boolean {
  return Object.values(res.skipped).some((n) => n > 0) || res.textCount > 0;
}
