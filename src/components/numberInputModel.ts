/**
 * Pure parsing model for the shared `NumberInput` component.
 *
 * Why this exists: a controlled `<input type="number" value={n} onChange={(e) => set(Number(e.target.value) || 0)}>`
 * loses partially typed values. While the user types "-" or "0." the browser reports `e.target.value === ''`,
 * the state becomes 0 and React writes "0" back into the field, so "-88" ends up as "088" (= 88) and
 * "0.1" as "01" (= 1). These helpers keep the user's draft text and only report complete numbers.
 */

/** Thousands groups after the first must have exactly 3 digits ("1.250.000", "12,345"). */
function isThousandsGrouping(intPart: string, sep: string): boolean {
  const groups = intPart.replace(/^[-+]/, '').split(sep);
  return groups.length > 1 && /^\d{1,3}$/.test(groups[0]) && groups.slice(1).every((g) => /^\d{3}$/.test(g));
}

/**
 * Normalise a typed or pasted number: trims, accepts the Unicode minus sign, a decimal comma (da-DK) and
 * thousands separators in either convention ("1.250,5" and "1,250.5" are both 1250.5).
 * Mixes that are not valid grouping ("1,25.5") are left unchanged so they parse as invalid, never as a wrong value.
 */
export function normalizeNumberDraft(raw: string): string {
  let s = raw.trim().replace(/−/g, '-');
  if (/\s/.test(s)) {
    // Spaces only as thousands separators ("1 250,5"); "1 2" is not silently read as 12.
    const m = s.match(/^([-+]?[\d\s]+)([.,]\d*)?$/);
    if (!m || !isThousandsGrouping(m[1].trim().replace(/\s+/g, ' '), ' ')) return s;
    s = s.replace(/\s+/g, '');
  }
  const hasComma = s.includes(',');
  const hasDot = s.includes('.');
  if (hasComma && hasDot) {
    // The separator that comes last is the decimal mark; the other one groups thousands.
    const dec = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
    const grp = dec === ',' ? '.' : ',';
    const cut = s.lastIndexOf(dec);
    const intPart = s.slice(0, cut);
    if (s.slice(cut + 1).includes(grp) || !isThousandsGrouping(intPart, grp)) return s;
    return `${intPart.split(grp).join('')}.${s.slice(cut + 1)}`;
  }
  if (hasComma) {
    const parts = s.split(',');
    if (parts.length === 2) return `${parts[0]}.${parts[1]}`; // decimal comma: "0,1", "-12,5"
    return isThousandsGrouping(s, ',') ? parts.join('') : s;
  }
  if (hasDot && s.split('.').length > 2) return isThousandsGrouping(s, '.') ? s.split('.').join('') : s;
  return s;
}

/** Parse a complete number from a draft, or return null while the draft is empty or unfinished ("-", "0.", "1e"). */
export function parseNumberDraft(raw: string): number | null {
  const s = normalizeNumberDraft(raw);
  if (!/^[-+]?(\d+(\.\d+)?|\.\d+)([eE][-+]?\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** True when the draft could still become a number with more typing (keeps "-", "-0.", ",", "1e-" etc.). */
/**
 * Value of a draft when the user leaves the field or presses Enter: like `parseNumberDraft`, but a trailing
 * decimal mark is finished as typed ("12." / "12," → 12). Still null for "-", "1e" or malformed text.
 */
export function commitNumberDraft(raw: string): number | null {
  const direct = parseNumberDraft(raw);
  if (direct !== null) return direct;
  const t = raw.trim();
  return /\d[.,]$/.test(t) ? parseNumberDraft(t.slice(0, -1)) : null;
}

export function isPartialNumberDraft(raw: string): boolean {
  const s = normalizeNumberDraft(raw);
  // A complete number that overflows ("1e309") can never become valid by typing more: it is invalid, not unfinished.
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s) && !Number.isFinite(Number(s))) return false;
  // An exponent needs a mantissa first: "e3" or "-.e5" can never become a number by typing more.
  return s === '' || /^[-+]?\d*\.?\d*$/.test(s) || /^[-+]?(\d+\.?\d*|\.\d+)[eE][-+]?\d*$/.test(s);
}

/** Clamp a parsed number to optional min/max bounds. */
export function clampNumber(n: number, min?: number, max?: number): number {
  let v = n;
  if (min !== undefined && Number.isFinite(min) && v < min) v = min;
  if (max !== undefined && Number.isFinite(max) && v > max) v = max;
  return v;
}

/** Format a stored number for display without float noise (0.1 + 0.2 → "0.3"). */
export function formatNumberForInput(n: number): string {
  if (!Number.isFinite(n)) return '';
  return String(Number(n.toPrecision(12)));
}

/** Arrow-key stepping that never accumulates float noise. */
export function stepNumber(current: number, step: number, dir: 1 | -1, min?: number, max?: number): number {
  const s = Number.isFinite(step) && step > 0 ? step : 1;
  const next = Number((current + dir * s).toPrecision(12));
  return clampNumber(next, min, max);
}

/**
 * Decide what one keystroke does in `NumberInput`: keep the new draft (`accept`) and, when it is a complete
 * number, report it to the parent (`emit`). Unfinished drafts ("-", "0.", "0,") are kept but not reported.
 */
export function acceptNumberKeystroke(nextDraft: string): { accept: boolean; emit: number | null } {
  const parsed = parseNumberDraft(nextDraft);
  if (parsed !== null) return { accept: true, emit: parsed };
  return { accept: isPartialNumberDraft(nextDraft), emit: null };
}

/** Test helper: type `text` character by character and return the final draft and the last value reported. */
export function simulateNumberTyping(text: string, initial = ''): { draft: string; value: number | null } {
  let draft = initial;
  let value: number | null = parseNumberDraft(initial);
  for (const ch of Array.from(text)) {
    const next = draft + ch;
    const r = acceptNumberKeystroke(next);
    if (!r.accept) continue;
    draft = next;
    if (r.emit !== null) value = r.emit;
  }
  return { draft, value };
}

/**
 * Whether a field that commits when it is left (`CommitNumberInput`) has a real change to report.
 * `next` is what was typed since focus: undefined = untouched or unfinished text, null = emptied, else the number.
 */
export function numberCommitChanged(next: number | null | undefined, stored: number | null): next is number | null {
  if (next === undefined) return false;
  if (next === null) return stored !== null;
  return Number.isFinite(next) && (stored === null || Math.abs(next - stored) > 1e-9);
}
