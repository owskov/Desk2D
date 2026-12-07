/**
 * Pure parsing model for the shared `NumberInput` component.
 *
 * Why this exists: a controlled `<input type="number" value={n} onChange={(e) => set(Number(e.target.value) || 0)}>`
 * loses partially typed values. While the user types "-" or "0." the browser reports `e.target.value === ''`,
 * the state becomes 0 and React writes "0" back into the field, so "-88" ends up as "088" (= 88) and
 * "0.1" as "01" (= 1). These helpers keep the user's draft text and only report complete numbers.
 */

/** Normalise a typed number: trims, accepts decimal comma (da-DK) and the Unicode minus sign. */
export function normalizeNumberDraft(raw: string): string {
  let s = raw.trim().replace(/−/g, '-').replace(/\s+/g, '');
  // A single comma and no dot is a decimal comma ("0,1"). With both, treat commas as thousands separators ("1,250.5").
  if (s.includes(',') && !s.includes('.')) {
    const parts = s.split(',');
    if (parts.length === 2) s = `${parts[0]}.${parts[1]}`;
  } else if (s.includes(',') && s.includes('.')) {
    s = s.replace(/,/g, '');
  }
  return s;
}

/** Parse a complete number from a draft, or return null while the draft is empty or unfinished ("-", "0.", "1e"). */
export function parseNumberDraft(raw: string): number | null {
  const s = normalizeNumberDraft(raw);
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** True when the draft could still become a number with more typing (keeps "-", "-0.", ",", "1e-" etc.). */
export function isPartialNumberDraft(raw: string): boolean {
  const s = normalizeNumberDraft(raw);
  return s === '' || /^[-+]?(\d*\.?\d*)([eE][-+]?\d*)?$/.test(s);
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
