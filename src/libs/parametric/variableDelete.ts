/**
 * Deleting a user variable (Parameters panel) without breaking anything that used it.
 *
 * The deleted name is replaced by its current value (full precision) inside every formula, so "width/2 + h" becomes
 * "120/2 + h" and keeps following h. Every surviving variable and dimension is validated before anything changes.
 */
import type { AppLanguage } from '../core/i18n';
import type { ParametricConstraint, UserParameter } from '../core/types';
import { evalParamExpr, resolveParameters } from './expressions';
import { paramMsg } from './parametricText';

const wordRe = (name: string, flags?: string) => new RegExp(`\\b${name}\\b`, flags);

/** True when a dimensional constraint is driven by any of the given variable names (label or formula). */
export function constraintUsesAny(c: ParametricConstraint, names: ReadonlySet<string>): boolean {
  if (c.category !== 'dimensional') return false;
  if (c.parameterName && names.has(c.parameterName)) return true;
  const expr = c.expression ?? '';
  for (const n of names) if (wordRe(n).test(expr)) return true;
  return false;
}

/** resolveParameters() reports in English; translate the common cases for the Danish app. */
export function localizeParamErrors(errors: readonly string[], lang: AppLanguage): string {
  if (lang !== 'da') return errors.join(' | ');
  return errors
    .map((e) =>
      e
        .replace(/Unknown parameter (\w+)/, 'Ukendt variabel $1')
        .replace(/Circular dependency:/, 'Cirkulær afhængighed:')
        .replace(/Duplicate parameter/, 'Variablen findes to gange')
        .replace(/Invalid or reserved parameter name/, 'Ugyldigt eller reserveret variabelnavn'),
    )
    .join(' | ');
}

export type VariableDeletePlan =
  | { ok: true; parameters: UserParameter[]; constraints: ParametricConstraint[] }
  | { ok: false; error: string };

export function planVariableDelete(
  params: readonly UserParameter[],
  constraints: readonly ParametricConstraint[],
  name: string,
  lang: AppLanguage = 'en',
): VariableDeletePlan {
  const values = resolveParameters([...params]).values;
  // Full precision (shortest round-trip text), so tiny values such as 1e-7 never collapse to 0.
  const valueText = Number.isFinite(values[name]) ? String(values[name]) : '0';
  const replacement = Number(valueText) < 0 ? `(${valueText})` : valueText;
  const substitute = (expr: string): string => (expr.trim() === name ? valueText : expr.replace(wordRe(name, 'g'), replacement));
  const refused = (why: string): VariableDeletePlan => ({
    ok: false,
    error: (lang === 'da' ? `"${name}" blev ikke slettet: ` : `"${name}" was not deleted: `) + why,
  });

  const nextParams = params
    .filter((x) => x.name !== name)
    .map((x) => {
      if (!wordRe(name).test(x.expression)) return x;
      const expression = substitute(x.expression);
      const v = evalParamExpr(expression, values);
      return { ...x, expression, value: v !== null && Number.isFinite(v) ? v : x.value };
    });
  const check = resolveParameters(nextParams);
  if (check.errors.length > 0) return refused(localizeParamErrors(check.errors, lang));
  if (nextParams.some((x) => !Number.isFinite(check.values[x.name]))) {
    return refused(lang === 'da' ? 'en formel ville blive ugyldig.' : 'a formula would become invalid.');
  }

  const names = new Set([name]);
  const nextConstraints: ParametricConstraint[] = [];
  for (const c of constraints) {
    const raw = constraintUsesAny(c, names) ? c.expression?.trim() || c.parameterName || '' : '';
    if (!raw) {
      nextConstraints.push(c);
      continue;
    }
    const expression = substitute(raw);
    const v = evalParamExpr(expression, check.values);
    if (v === null || !Number.isFinite(v) || (c.kind !== 'angle' && v <= 0)) {
      return refused(paramMsg('badFormula', { expr: expression, known: '' }, lang));
    }
    const next: ParametricConstraint = { ...c, expression, targetValue: v };
    if (next.parameterName === name) delete next.parameterName;
    nextConstraints.push(next);
  }
  return { ok: true, parameters: nextParams, constraints: nextConstraints };
}
