import type { CadUnit, DwgCompareChangedPair } from '@core/index';
import { trUi, type AppLanguage } from '@core/i18n';

/**
 * What changed on one object, read older → newer, in the drawing's unit and decimals (sammenlign-panel-01). The
 * result list and the CSV say the same thing: a circle by its diameter (Ø40 → Ø50 mm), an arc by its radius
 * (R15 → R20 mm), a line by its length, a dimension by the value it shows (200 → 220 mm), a text by its old and new text.
 */
export interface CompareChangeFormat {
  lang: AppLanguage;
  /** The drawing's unit, written after a length (mm, in …). */
  units: CadUnit;
  /** The drawing's decimals (Settings › precision): the most digits shown after the decimal mark. */
  precision: number;
  /** ',' or '.' — the list follows the app language, the CSV its separator. */
  decimalMark: ',' | '.';
}

export interface CompareChangeText {
  /** What is compared, in the app language: Diameter, Radius, Length, Value, Text, Layer. */
  label: string;
  /** "Ø40 → Ø50 mm", "200 → 220", "“REV 1” → “REV 2”". */
  values: string;
}

/** A length with at most the drawing's decimals, without trailing zeros, with the language's decimal mark. */
export function formatCompareLength(v: number, fmt: Pick<CompareChangeFormat, 'precision' | 'decimalMark'>): string {
  if (!Number.isFinite(v)) return '';
  const digits = Math.max(0, Math.min(8, Math.round(fmt.precision)));
  // "+ 0" turns -0 into 0.
  const text = String(Number(v.toFixed(digits)) + 0);
  return fmt.decimalMark === ',' ? text.replace('.', ',') : text;
}

export function compareChangeText(change: DwgCompareChangedPair, currentIsNewer: boolean, fmt: CompareChangeFormat, quote = true): CompareChangeText {
  const [before, after] = currentIsNewer ? [change.valueB, change.valueA] : [change.valueA, change.valueB];
  const tr = (s: string) => trUi(s, fmt.lang);
  const len = (v: number | string) => (typeof v === 'number' ? formatCompareLength(v, fmt) : v);
  const unit = ` ${fmt.units}`;
  const q = (v: number | string) => (quote ? `“${v}”` : String(v));
  switch (change.kind) {
    case 'radius': {
      const isCircle = change.to.type === 'circle';
      const shown = (v: number | string) => (typeof v === 'number' ? (isCircle ? `Ø${len(v * 2)}` : `R${len(v)}`) : v);
      return { label: isCircle ? tr('Diameter') : tr('Radius'), values: `${shown(before)} → ${shown(after)}${unit}` };
    }
    case 'length':
      return { label: tr('Length'), values: `${len(before)} → ${len(after)}${unit}` };
    case 'dimension': {
      // The value as the dimension shows it, with the list's decimal mark (200.00 → 200,00 in a Danish list).
      const shown = (v: number | string) => (fmt.decimalMark === ',' ? String(v).replace(/(\d)\.(\d)/g, '$1,$2') : String(v));
      // A plain number is a length in the drawing's unit (200,00 → 220,00 mm); an angle or a text keeps its own sign.
      const plain = (v: number | string) => typeof v === 'number' || /^-?\d+(?:\.\d+)?$/.test(v.trim());
      return { label: tr('Value'), values: `${shown(before)} → ${shown(after)}${plain(before) && plain(after) ? unit : ''}` };
    }
    case 'text':
      return { label: tr('Text'), values: `${q(before)} → ${q(after)}` };
    case 'layer':
      return { label: tr('Layer'), values: `${before} → ${after}` };
  }
}
