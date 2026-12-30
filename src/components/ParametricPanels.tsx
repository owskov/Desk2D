import React, { useEffect, useMemo, useState } from 'react';
import {
  type AppLanguage,
  trBi,
  trFmt,
  type CadDocument,
  type CadEntity,
  type DimensionalConstraintKind,
  type GeometricConstraintKind,
  type ParametricConstraint,
  type UserParameter,
  isEntityLocked,
  isEntityVisible,
} from '@core/index';
import { isMutantActive } from '@core/testHooks';
import { trUi } from '@core/i18n';
import { convertSketchDimsToDimensions, planSketchDimConversion, sketchDimConversionMessage, sketchDimSkipNote } from '../libs/parametric/sketchDimExport';
import { ConfirmDialog, type ConfirmDialogRequest } from './ConfirmDialog';
import {
  getCachedParametricDof,
  constraintKindHelp,
  constraintKindName,
  constraintValueText,
  describeConstraint,
  describeEntity,
  getConstraintEntityBounds,
  measureBuilderDimensionValue,
  type InteractiveConstraintPickSpec,
  isEntityCompatibleWithConstraint,
  paramMsg,
  resolveParameters,
  solveConstraintsSafe,
  tryApplyConstraintSafely,
  validateConstraintEntities,
  constraintUsesAny,
  dimensionValueMustBePositive,
  evalParamExpr,
  exprUsesVariable,
  localizeParamErrors,
  planVariableDelete,
  solveVariableChange,
  verifyAndSolveAll,
} from '@parametric/index';

/**
 * Parametric panels (owner review 2026-12):
 * - docked & non-modal (the drawing re-solves visibly while you work),
 * - plain-language names (no HORIZONTALDIST), Danish when the app is Danish,
 * - variables editable in place, constraints listed with the object they sit on and selectable on the canvas,
 * - one place per action: Auto-constrain and "delete all" live on the Parametric Ribbon tab only.
 */

export interface ParametricPanelProps {
  doc: CadDocument;
  initialTab?: string;
  selectedIds: Set<string>;
  activeBeditBlock?: string | null;
  uiLang: AppLanguage;
  selectedConstraintId?: string | null;
  onClose: () => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    /** Panels commit an already solved / validated result: the central commit must not re-solve it again. */
    opts?: { skipConstraintSolve?: boolean; onOutcome?: (applied: boolean) => void },
  ) => void;
  onLog: (lines: string[]) => void;
  onFocusConstraint?: (constraintId: string) => void;
  onStartConstrainPick?: (spec: InteractiveConstraintPickSpec, preselectedIds?: readonly string[]) => void;
}

const GEOM_KINDS: GeometricConstraintKind[] = [
  'horizontal', 'vertical', 'coincident', 'perpendicular', 'parallel', 'equal',
  'concentric', 'tangent', 'collinear', 'symmetric', 'smooth', 'fix',
];
const DIM_KINDS: DimensionalConstraintKind[] = ['distance', 'horizontalDist', 'verticalDist', 'diameter', 'radius', 'angle'];

/** Small, recognisable glyphs; the text label next to them carries the meaning. */
const KIND_GLYPH: Record<ParametricConstraint['kind'], string> = {
  horizontal: '—',
  vertical: '|',
  coincident: '•',
  perpendicular: '⊥',
  parallel: '∥',
  equal: '=',
  concentric: '◎',
  tangent: '◠',
  collinear: '⋯',
  symmetric: '⇋',
  smooth: '∿',
  fix: '⚓',
  distance: '↔',
  horizontalDist: '⇿',
  verticalDist: '↕',
  diameter: 'Ø',
  radius: 'R',
  angle: '∠',
};

const t = (lang: AppLanguage, en: string, da: string) => trBi(en, da, lang);
const objectCount = (n: number, lang: AppLanguage) =>
  `${n} ${n === 1 ? t(lang, 'object', 'objekt') : t(lang, 'objects', 'objekter')}`;

/* ------------------------------------------------------------------------------------------------ */
/* Add constraint (GEOMCONSTRAINT / DIMCONSTRAINT)                                                   */
/* ------------------------------------------------------------------------------------------------ */

export const ConstraintBuilderPanel: React.FC<ParametricPanelProps> = ({
  doc,
  initialTab,
  selectedIds,
  activeBeditBlock,
  uiLang,
  onClose,
  onCommitDoc,
  onLog,
  onStartConstrainPick,
}) => {
  const [cat, setCat] = useState<'geometric' | 'dimensional'>(initialTab === 'dim' ? 'dimensional' : 'geometric');
  const [gKind, setGKind] = useState<GeometricConstraintKind>('horizontal');
  const [dKind, setDKind] = useState<DimensionalConstraintKind>('distance');
  const [expr, setExpr] = useState('');
  /** Once the user types a value we never overwrite it with the measured one. */
  const [exprTouched, setExprTouched] = useState(false);
  const [paramName, setParamName] = useState('');
  const [overwriteExistingParam, setOverwriteExistingParam] = useState(false);
  /** `basis` = what the message was computed for; a one-click fix is only offered while that is unchanged. */
  const [error, setError] = useState<{ message: string; removableId?: string; basis?: string } | null>(null);
  useEffect(() => {
    if (initialTab === 'dim') setCat('dimensional');
    else if (initialTab === 'geom') setCat('geometric');
  }, [initialTab]);

  const activeKind = cat === 'geometric' ? gKind : dKind;
  const bounds = getConstraintEntityBounds(cat, activeKind);
  const existingParam = useMemo(() => {
    if (cat !== 'dimensional') return undefined;
    const clean = paramName.trim();
    return clean ? (doc.parameters ?? []).find((p) => p.name === clean) : undefined;
  }, [cat, paramName, doc.parameters]);

  const { compatibleIds, compatibleEntities, preseedIds, compatibilityWarning } = useMemo(() => {
    const byId = new Map(doc.entities.map((e) => [e.id, e]));
    let skippedLocked = 0;
    let skippedHidden = 0;
    const picked: CadEntity[] = [];
    const compat: CadEntity[] = [];
    for (const id of selectedIds) {
      const ent = byId.get(id);
      if (!ent) continue;
      picked.push(ent);
      if (!isEntityVisible(ent, doc)) {
        skippedHidden++;
        continue;
      }
      if (isEntityLocked(ent, doc)) {
        skippedLocked++;
        continue;
      }
      if (activeKind === 'symmetric' && compat.length === 2) {
        if (ent.type === 'line' || (ent.type === 'polyline' && ent.vertices.length >= 2)) compat.push(ent);
        continue;
      }
      if (isEntityCompatibleWithConstraint(ent, cat, activeKind).ok) compat.push(ent);
    }
    const slice = compat.slice(0, bounds.max);
    const check = validateConstraintEntities(slice, cat, activeKind, true);
    let warn: string | null = null;
    if (picked.length > 0 && !check.ok) {
      if (slice.length === 0 && skippedLocked > 0) {
        warn = trFmt('{v0} selected object(s) are on a locked layer.', { v0: skippedLocked }, uiLang);
      } else if (slice.length === 0 && skippedHidden > 0) {
        warn = trFmt('{v0} selected object(s) are on a hidden layer.', { v0: skippedHidden }, uiLang);
      } else {
        warn = check.reason ?? null;
      }
    }
    const canPreseed = slice.length < bounds.min && validateConstraintEntities(slice, cat, activeKind, false).ok;
    return {
      compatibleIds: slice.map((e) => e.id),
      compatibleEntities: slice,
      preseedIds: canPreseed ? slice.map((e) => e.id) : [],
      compatibilityWarning: warn,
    };
  }, [doc, selectedIds, cat, activeKind, bounds.min, bounds.max, uiLang]);

  // Prefill the value with what the selection measures today (Ø8 stays 8 instead of jumping to 100).
  const measuredText = useMemo(() => {
    if (cat !== 'dimensional' || compatibleEntities.length < bounds.min) return null;
    const m = measureBuilderDimensionValue(doc, dKind, compatibleEntities);
    return m !== null && Number.isFinite(m) ? String(Number(m.toFixed(6))) : null;
  }, [cat, dKind, doc, compatibleEntities, bounds.min]);
  // Derived synchronously during render (never in a post-paint useEffect) so switching constraint kind
  // or selection never overwrites input.value asynchronously under a fast user's cursor or selection.
  const shownExpr = exprTouched ? expr : (measuredText ?? '');

  // Objects, rule, value and the drawing's rules the current result refers to. When any of them changes (another
  // selection, kind or value, or a rule edited elsewhere), an earlier conflict message and its fix no longer apply.
  const basis = JSON.stringify([
    cat,
    activeKind,
    compatibleIds,
    cat === 'dimensional' ? [shownExpr, exprTouched, paramName, overwriteExistingParam] : null,
    (doc.constraints ?? []).map((c) => `${c.id}:${c.expression ?? ''}:${c.targetValue ?? ''}`),
  ]);
  useEffect(() => {
    setError((cur) => (cur?.basis && cur.basis !== basis ? null : cur));
  }, [basis]);

  const canApplyDirect =
    compatibleEntities.length >= bounds.min && validateConstraintEntities(compatibleEntities, cat, activeKind, true).ok;
  const deadEndMutant =
    typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' &&
    __FREE2DCAD_MUTANT_HARNESS__ &&
    isMutantActive('M16_CONSTRAINT_DEADEND_DISABLED');

  const blockedReason = (): string | null => {
    if (doc.activeTraceId) return t(uiLang, 'Exit Trace review mode first.', 'Afslut Trace-gennemgang først.');
    if (activeBeditBlock) {
      return trFmt('Close the Block Editor ("{v0}") first.', { v0: activeBeditBlock }, uiLang);
    }
    return null;
  };

  const dimSpec = () =>
    cat === 'dimensional'
      ? {
          // Untouched value: use what the objects measure (picked on the canvas later, if nothing is selected yet),
          // so a verb-first Ø8 hole stays Ø8 instead of jumping to a default.
          expression: exprTouched ? expr.trim() || undefined : undefined, // blank → measured at apply time, full precision
          parameterName: paramName.trim() || undefined,
          overwriteExistingParam: Boolean(existingParam && overwriteExistingParam),
        }
      : {};

  const startCanvasPick = () => {
    const blocked = blockedReason();
    if (blocked) {
      setError({ message: blocked });
      return;
    }
    if (!onStartConstrainPick) return;
    onStartConstrainPick({ category: cat, kind: activeKind, ...dimSpec() }, preseedIds);
    onClose();
  };

  const apply = (removeConstraintIds?: string[]) => {
    const blocked = blockedReason();
    if (blocked) {
      setError({ message: blocked });
      return;
    }
    if (!canApplyDirect) {
      if (onStartConstrainPick) startCanvasPick();
      else setError({ message: compatibilityWarning ?? trFmt('Select {v0} first.', { v0: objectCount(bounds.min, uiLang) }, uiLang) });
      return;
    }
    const outcome = tryApplyConstraintSafely(doc, {
      category: cat,
      kind: activeKind,
      entityIds: compatibleIds,
      ...dimSpec(),
      ...(removeConstraintIds ? { removeConstraintIds } : {}),
      lang: uiLang,
    });
    if (!outcome.ok) {
      const message = outcome.warning ?? paramMsg('unstable', undefined, uiLang);
      setError({ message, removableId: outcome.removableIds?.[0], basis });
      onLog([`CONSTRAINT: ${message}`]);
      return;
    }
    setError(null);
    const solvedDoc = outcome.doc;
    onCommitDoc(() => solvedDoc, true, {
      skipConstraintSolve: true,
      onOutcome: (applied) => {
        if (!applied) {
          setError({ message: paramMsg('editRejected', undefined, uiLang), basis });
          return;
        }
        onLog([
          `CONSTRAINT: ${t(uiLang, 'Added', 'Tilføjede')} "${constraintKindName(activeKind, uiLang)}" ${t(uiLang, 'and solved', 'og regnede om')}.`,
          ...(outcome.note ? [`CONSTRAINT: ${outcome.note}`] : []),
        ]);
        onClose();
      },
    });
  };

  const kinds: ReadonlyArray<ParametricConstraint['kind']> = cat === 'geometric' ? GEOM_KINDS : DIM_KINDS;
  const removable =
    error?.removableId && error.basis === basis ? (doc.constraints ?? []).find((c) => c.id === error.removableId) : undefined;
  const need = Math.max(1, bounds.min - preseedIds.length);
  const countText =
    bounds.min === bounds.max
      ? objectCount(bounds.min, uiLang)
      : trFmt('{v0}–{v1} objects', { v0: bounds.min, v1: bounds.max }, uiLang);
  const paramNames = (doc.parameters ?? []).map((p) => p.name);

  return (
    <>
      <div className="modal-header">
        <h3>{t(uiLang, 'Add constraint', 'Tilføj binding')}</h3>
        <button type="button" onClick={onClose} aria-label={t(uiLang, 'Close', 'Luk')} title={t(uiLang, 'Close (Esc)', 'Luk (Esc)')}>
          ✕
        </button>
      </div>
      <div className="modal-body">
        <div className="mini-row" role="tablist" style={{ marginBottom: 6 }}>
          <button
            type="button"
            role="tab"
            aria-selected={cat === 'geometric'}
            data-testid="constraint-tab-geom"
            className={`mini-btn ${cat === 'geometric' ? 'accent' : ''}`}
            onClick={() => {
              setCat('geometric');
              setError(null);
            }}
            title={t(uiLang, 'Shape rules: horizontal, parallel, tangent … (GEOMCONSTRAINT)', 'Formregler: vandret, parallel, tangent … (GEOMCONSTRAINT)')}
          >
            {t(uiLang, 'Shape rules', 'Formregler')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={cat === 'dimensional'}
            data-testid="constraint-tab-dim"
            className={`mini-btn ${cat === 'dimensional' ? 'accent' : ''}`}
            onClick={() => {
              setCat('dimensional');
              setError(null);
            }}
            title={t(uiLang, 'Dimensions: lengths, distances, diameters, angles (DIMCONSTRAINT)', 'Mål: længder, afstande, diametre, vinkler (DIMCONSTRAINT)')}
          >
            {t(uiLang, 'Dimensions', 'Mål')}
          </button>
        </div>

        <div className="param-kind-grid" role="radiogroup" aria-label={t(uiLang, 'Constraint type', 'Type af binding')}>
          {kinds.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={activeKind === k}
              data-testid={`constraint-kind-${k}`}
              className={`param-kind-btn ${activeKind === k ? 'active' : ''}`}
              title={constraintKindHelp(k, uiLang)}
              onClick={() => {
                if (cat === 'geometric') setGKind(k as GeometricConstraintKind);
                else setDKind(k as DimensionalConstraintKind);
                setError(null);
              }}
            >
              <span className="param-kind-glyph" aria-hidden="true">{KIND_GLYPH[k]}</span>
              <span>{constraintKindName(k, uiLang)}</span>
            </button>
          ))}
        </div>
        <p className="param-help" data-testid="constraint-kind-help">
          <strong>{constraintKindName(activeKind, uiLang)}:</strong> {constraintKindHelp(activeKind, uiLang)}{' '}
          {t(uiLang, 'Needs', 'Kræver')} {countText}.{' '}
          {!canApplyDirect && t(uiLang, 'Pick on the drawing next.', 'Vælg på tegningen bagefter.')}
        </p>

        {cat === 'dimensional' && (
          <div className="grid-2" style={{ gap: 6 }}>
            <label>
              {t(uiLang, 'Value', 'Værdi')}
              <input
                type="text"
                value={shownExpr}
                data-testid="constraint-value-input"
                list="param-name-suggestions"
                onChange={(e) => {
                  setExpr(e.target.value);
                  setExprTouched(true);
                  setError(null);
                }}
                placeholder={t(uiLang, 'Empty uses current size', 'Tomt felt bruger nuværende mål')}
              />
            </label>
            <label>
              {t(uiLang, 'Save as variable (optional)', 'Gem som variabel (valgfrit)')}
              <input
                type="text"
                value={paramName}
                data-testid="constraint-param-name-input"
                onChange={(e) => {
                  setParamName(e.target.value);
                  setOverwriteExistingParam(false);
                  setError(null);
                }}
                placeholder={t(uiLang, 'e.g. width', 'fx bredde')}
              />
            </label>
            <datalist id="param-name-suggestions">
              {paramNames.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            <p className="param-help span-2" style={{ margin: 0 }}>
              {t(
                uiLang,
                'A value can be a number, a variable (e.g. width) or a formula (e.g. width/2 + 10). Change variables later in Parameters and the drawing follows.',
                'Et mål kan være et tal, en variabel (fx bredde) eller en formel (fx bredde/2 + 10). Ret variablen senere i Parametre, så følger tegningen med.',
              )}
            </p>
            {existingParam && (
              <div className="span-2" style={{ fontSize: 11.5, display: 'grid', gap: 4 }}>
                <span className="prop-hint" style={{ margin: 0 }}>
                  {t(uiLang, 'Variable', 'Variablen')} <code>{existingParam.name}</code>{' '}
                  {t(uiLang, 'already exists', 'findes allerede')} (= {Number.isFinite(existingParam.value) ? existingParam.value : existingParam.expression}).{' '}
                  {t(uiLang, 'The new dimension uses its current value.', 'Det nye mål bruger dens nuværende værdi.')}
                </span>
                <label className="check-inline">
                  <input
                    type="checkbox"
                    data-testid="constraint-overwrite-param-checkbox"
                    checked={overwriteExistingParam}
                    onChange={(e) => setOverwriteExistingParam(e.target.checked)}
                  />
                  {t(uiLang, 'Set', 'Sæt')} <code>{existingParam.name}</code> ={' '}
                  {(() => {
                    const eff = (exprTouched ? expr.trim() : '') || measuredText;
                    return eff ? `"${eff}"` : t(uiLang, '(the size you pick)', '(målet du vælger)');
                  })()}{' '}
                  {t(uiLang, '(moves everything that uses it)', '(flytter alt der bruger den)')}
                </label>
              </div>
            )}
          </div>
        )}

        {(error || compatibilityWarning) && (
          <div role="alert" className="param-alert">
            <div>{error?.message ?? compatibilityWarning}</div>
            {removable && (
              <button
                type="button"
                className="mini-btn"
                data-testid="constraint-remove-conflict-btn"
                onClick={() => apply([removable.id])}
              >
                {t(uiLang, 'Remove', 'Fjern')} "{describeConstraint(removable, doc, uiLang)}" {t(uiLang, '& apply', 'og anvend')}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>
          {t(uiLang, 'Close', 'Luk')}
        </button>
        {canApplyDirect && onStartConstrainPick && !deadEndMutant && (
          <button type="button" className="btn-secondary" onClick={startCanvasPick}>
            {t(uiLang, 'Pick other objects…', 'Vælg andre objekter…')}
          </button>
        )}
        <button
          type="button"
          data-testid="constraint-primary-btn"
          className="btn-primary"
          disabled={deadEndMutant && !canApplyDirect}
          onClick={canApplyDirect ? () => apply() : startCanvasPick}
        >
          {deadEndMutant && !canApplyDirect
            ? 'Apply & Solve'
            : canApplyDirect
              ? trFmt('Apply to {v0}', { v0: objectCount(compatibleIds.length, uiLang) }, uiLang)
              : trFmt('Pick {v0} on Canvas →', { v0: objectCount(need, uiLang) }, uiLang)}
        </button>
      </div>
    </>
  );
};

/* ------------------------------------------------------------------------------------------------ */
/* Parameters & constraints (PARAMETERS)                                                             */
/* ------------------------------------------------------------------------------------------------ */

/** Variable names that (transitively) depend on `name`, excluding `name` itself. */
function dependentVariables(params: readonly UserParameter[], name: string): Set<string> {
  const out = new Set<string>();
  let frontier = [name];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const p of params) {
      if (out.has(p.name) || p.name === name) continue;
      if (frontier.some((f) => exprUsesVariable(p.expression, f))) {
        out.add(p.name);
        next.push(p.name);
      }
    }
    frontier = next;
  }
  return out;
}

export const ParametersPanel: React.FC<ParametricPanelProps> = ({
  doc,
  initialTab,
  selectedIds,
  uiLang,
  selectedConstraintId,
  activeBeditBlock,
  onClose,
  onCommitDoc,
  onLog,
  onFocusConstraint,
}) => {
  const params = doc.parameters ?? [];
  const constraints = doc.constraints ?? [];
  const { resolved, values, errors } = useMemo(() => resolveParameters(params), [params]);
  const [newName, setNewName] = useState('');
  const [newExpr, setNewExpr] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  /** One-click fix for a variable value that a rule blocks: valid only while the drawing's rules are unchanged. */
  const [fixOffer, setFixOffer] = useState<{ name: string; expression: string; removeId: string; stamp: string; source: 'row' | 'new' } | null>(null);
  const rulesStamp = (doc.constraints ?? []).map((c) => `${c.id}:${c.expression ?? ''}:${c.targetValue ?? ''}`).join('|') + '#' + params.map((p) => `${p.name}=${p.expression}`).join('|');
  const [rowEdits, setRowEdits] = useState<Record<string, string>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  // The offered fix is for one exact value: typing another value in that row (or the "new variable" box) withdraws it.
  useEffect(() => {
    setFixOffer((cur) => {
      if (!cur) return cur;
      // Bound to the draft it was computed for: editing it, or Escape (which drops the draft), withdraws the offer.
      const typed = cur.source === 'row' ? rowEdits[cur.name] : newName.trim() === cur.name ? newExpr : undefined;
      return typed === undefined || typed.trim() !== cur.expression ? null : cur;
    });
  }, [rowEdits, newName, newExpr]);
  /** Escape in the "new variable" boxes: the first press drops a pending fix offer / error for that draft (the panel stays open). */
  const escapeNewDraft = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Escape') return;
    const hasOffer = fixOffer?.source === 'new';
    if (!hasOffer && !formError) return; // nothing to withdraw: let Escape close the panel as usual
    e.stopPropagation();
    if (hasOffer) setFixOffer(null);
    setFormError(null);
    delete e.currentTarget.dataset.d2dTyped; // the draft step is over: the next Escape closes the panel as usual
  };
  // "Only constraints on the selected objects" — also switched on when opened from a "+N" badge.
  const [onlySelection, setOnlySelection] = useState(initialTab === 'selected');
  useEffect(() => {
    setOnlySelection(initialTab === 'selected' || Boolean(initialTab?.startsWith('ids:')));
  }, [initialTab]);
  // "+N" badge: show exactly the hidden constraints (the drawing selection is left alone).
  const [focusIds, setFocusIds] = useState<Set<string> | null>(null);
  useEffect(() => {
    setFocusIds(initialTab?.startsWith('ids:') ? new Set(initialTab.slice(4).split(',').filter(Boolean)) : null);
  }, [initialTab]);
  const byId = useMemo(() => new Map(doc.entities.map((e) => [e.id, e])), [doc.entities]);

  const [confirmReq, setConfirmReq] = useState<ConfirmDialogRequest | null>(null);

  /** How many constraints and variables (directly or through other variables) use each variable. */
  const usage = useMemo(() => {
    const map = new Map<string, { constraints: number; variables: number }>();
    for (const p of params) {
      const deps = dependentVariables(params, p.name);
      const names = new Set([p.name, ...deps]);
      map.set(p.name, { constraints: constraints.filter((c) => constraintUsesAny(c, names)).length, variables: deps.size });
    }
    return map;
  }, [constraints, params]);

  /** The panel stays docked while modes change: never edit the base drawing during Trace or in the Block Editor. */
  const blockedReason = (): string | null => {
    if (doc.activeTraceId) return t(uiLang, 'Exit Trace review mode first.', 'Afslut Trace-gennemgang først.');
    if (activeBeditBlock) {
      return trFmt('Close the Block Editor ("{v0}") first.', { v0: activeBeditBlock }, uiLang);
    }
    return null;
  };
  const guard = (): boolean => {
    const why = blockedReason();
    if (why) setFormError(why);
    return Boolean(why);
  };

  /** Set (add or change) a variable and re-solve with the minimal-change solver; the panel stays open. */
  const setVariable = (
    name: string,
    expression: string,
    onError: (msg: string) => void,
    removeIds?: readonly string[],
    offerSource: 'row' | 'new' = 'row',
  ): boolean => {
    setFixOffer(null);
    const blocked = blockedReason();
    if (blocked) {
      onError(blocked);
      return false;
    }
    const clean = name.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(clean)) {
      onError(paramMsg('badParamName', { name: clean || '…' }, uiLang));
      return false;
    }
    if (!expression.trim()) {
      onError(paramMsg('needValue', undefined, uiLang));
      return false;
    }
    const exprClean = expression.trim();
    const existing = params.find((p) => p.name === clean);
    const candidate: UserParameter[] = existing
      ? params.map((p) => (p.name === clean ? { ...p, expression: exprClean } : p))
      : [...params, { name: clean, expression: exprClean, value: 0 }];
    const validation = resolveParameters(candidate);
    if (validation.errors.length > 0) {
      onError(localizeParamErrors(validation.errors, uiLang));
      return false;
    }
    // Every dimension driven by the variable — directly or through variables that use it — keeps its first object
    // in place, and only the objects connected to those dimensions are re-solved (unrelated tangents etc. stay put).
    const names = new Set([clean, ...dependentVariables(candidate, clean)]);
    const baseConstraints = removeIds ? constraints.filter((c) => !removeIds.includes(c.id)) : constraints;
    const baseDoc: CadDocument = removeIds ? { ...doc, constraints: baseConstraints } : doc;
    const driven = baseConstraints.filter((c) => constraintUsesAny(c, names));
    // Same value rule as everywhere else: a driven length / radius must stay > 0 — say so before any solving.
    for (const c of driven) {
      const raw = c.expression?.trim() || c.parameterName || '';
      const v = raw ? evalParamExpr(raw, validation.values) : null;
      if (v !== null && Number.isFinite(v) && dimensionValueMustBePositive(c.kind) && v <= 0) {
        onError(paramMsg('mustBePositive', { what: `${constraintKindName(c.kind, uiLang)} (${raw})`, v: Number(v.toFixed(6)) }, uiLang));
        return false;
      }
    }
    if (driven.length === 0) {
      // Nothing uses it yet: store the variable without re-solving the drawing.
      const resolvedParams = validation.resolved;
      onCommitDoc((d) => ({ ...d, parameters: resolvedParams, ...(removeIds ? { constraints: baseConstraints } : {}) }), true, {
        skipConstraintSolve: true,
      });
      onLog([`PARAMETERS: ${clean} = ${exprClean}`]);
      return true;
    }
    const withParams: CadDocument = { ...baseDoc, parameters: validation.resolved };
    // A bound figure keeps its origin (greb-paa-bundet-01); one dimension uses the corner plan, several are checked
    // so that every end that met still meets.
    const result = solveVariableChange(
      baseDoc,
      withParams,
      driven,
      trFmt('Could not satisfy the constraints with {v0} = {v1}; drawing left unchanged.', { v0: clean, v1: exprClean }, uiLang),
      uiLang,
    );
    if (!result.ok) {
      if (!removeIds && result.removableId) {
        setFixOffer({ name: clean, expression: exprClean, removeId: result.removableId, stamp: rulesStamp, source: offerSource });
      }
      onError(result.message);
      onLog([`PARAMETERS: ${result.message}`]);
      return false;
    }
    const solvedDoc = result.doc;
    onCommitDoc(() => solvedDoc, true, { skipConstraintSolve: true });
    onLog([`PARAMETERS: ${clean} = ${exprClean} ${t(uiLang, '— drawing updated.', '— tegningen er opdateret.')}`, ...(result.note ? [result.note] : [])]);
    return true;
  };

  const addVariable = () => {
    if (setVariable(newName, newExpr, (msg) => setFormError(msg), undefined, 'new')) {
      setFormError(null);
      setNewName('');
      setNewExpr('');
    }
  };

  const commitRow = (name: string) => {
    const draft = rowEdits[name];
    if (draft === undefined) return;
    const current = params.find((p) => p.name === name)?.expression;
    if (draft.trim() === (current ?? '').trim()) {
      setRowEdits(({ [name]: _drop, ...rest }) => rest);
      return;
    }
    const ok = setVariable(name, draft, (msg) => setRowErrors((m) => ({ ...m, [name]: msg })));
    if (ok) {
      setRowEdits(({ [name]: _drop, ...rest }) => rest);
      setRowErrors(({ [name]: _drop, ...rest }) => rest);
    }
  };

  /**
   * Delete a variable. Everything that used it — dimensions with formulas such as width/2 and variables such as
   * h = width * 0.5 — keeps its current computed value, so nothing is left pointing at a missing name.
   */
  const performDeleteVariable = (name: string) => {
    // Everything that used it keeps its current value (full precision); nothing is changed if a formula would break.
    const plan = planVariableDelete(params, constraints, name, uiLang);
    if (!plan.ok) {
      setFormError(plan.error);
      return;
    }
    setFormError(null);
    // Forget any half-typed edit / error of the deleted row (a new variable with the same name starts clean).
    setRowEdits(({ [name]: _drop, ...rest }) => rest);
    setRowErrors(({ [name]: _drop, ...rest }) => rest);
    onCommitDoc((d) => ({ ...d, parameters: plan.parameters, constraints: plan.constraints }), true, { skipConstraintSolve: true });
    onLog([`PARAMETERS: ${t(uiLang, 'Deleted variable', 'Slettede variablen')} ${name}.`]);
  };

  const deleteVariable = (name: string) => {
    if (guard()) return;
    const use = usage.get(name) ?? { constraints: 0, variables: 0 };
    if (use.constraints + use.variables > 0) {
      setConfirmReq({
        title: trFmt('Delete variable "{v0}"?', { v0: name }, uiLang),
        message: trFmt(
          '"{v0}" is used by {v1} constraint(s) and {v2} other variable(s). Delete it anyway?',
          { v0: name, v1: use.constraints, v2: use.variables }, uiLang,
        ),
        detail: t(
          uiLang,
          'Existing constraints and formulas keep their current computed value.',
          'Eksisterende bindinger og formler beholder deres nuværende beregnede værdi.',
        ),
        confirmLabel: t(uiLang, 'Delete Variable', 'Slet variabel'),
        confirmTone: 'danger',
        cancelLabel: t(uiLang, 'Cancel', 'Annullér'),
        onConfirm: () => performDeleteVariable(name),
      });
      return;
    }
    performDeleteVariable(name);
  };

  const dof = useMemo(() => (constraints.length > 0 ? getCachedParametricDof(doc) : null), [doc, constraints.length]);
  // Sketch dimensions that only show on screen (skitsemaal-eksport-01): one click shows them as drawing dimensions.
  const sketchPlan = useMemo(() => planSketchDimConversion(doc), [doc]);
  const showSketchDims = () => {
    let line = '';
    onCommitDoc((d) => {
      const res = convertSketchDimsToDimensions(d);
      line = sketchDimConversionMessage(res, uiLang);
      return res.doc;
    }, true, { skipConstraintSolve: true, onOutcome: (applied) => { if (applied && line) onLog([line]); } });
  };
  const visibleConstraints = onlySelection
    ? constraints.filter((c) =>
        focusIds ? focusIds.has(c.id) : c.id === selectedConstraintId || c.entityIds.some((id) => selectedIds.has(id)),
      )
    : constraints;

  return (
    <>
      <div className="modal-header">
        <h3>{t(uiLang, 'Parameters & constraints', 'Parametre og bindinger')}</h3>
        <button type="button" onClick={onClose} aria-label={t(uiLang, 'Close', 'Luk')} title={t(uiLang, 'Close (Esc)', 'Luk (Esc)')}>
          ✕
        </button>
      </div>
      <div className="modal-body">
        <div className="prop-section-title">{t(uiLang, 'Variables', 'Variabler')}</div>
        <p className="param-help">
          {t(
            uiLang,
            'Use a variable in any dimension by typing its name (e.g. width) or a formula (width/2). Edit a value below and the drawing updates right away.',
            'Brug en variabel i et mål ved at skrive dens navn (fx bredde) eller en formel (bredde/2). Ret en værdi herunder, så opdateres tegningen med det samme.',
          )}
        </p>
        {resolved.length > 0 && (
          <table className="param-table" data-testid="param-var-table" style={{ marginBottom: 8 }}>
            <thead>
              <tr>
                <th>{t(uiLang, 'Name', 'Navn')}</th>
                <th>{t(uiLang, 'Value / formula', 'Værdi / formel')}</th>
                <th>=</th>
                <th aria-label={t(uiLang, 'Delete', 'Slet')} />
              </tr>
            </thead>
            <tbody>
              {resolved.map((p) => (
                <tr key={p.name}>
                  <td>
                    <code>{p.name}</code>
                  </td>
                  <td>
                    <input
                      type="text"
                      aria-label={`${p.name} ${t(uiLang, 'value', 'værdi')}`}
                      data-testid={`param-var-expr-${p.name}`}
                      value={rowEdits[p.name] ?? p.expression}
                      onChange={(e) => {
                        const v = e.target.value;
                        setRowEdits((m) => ({ ...m, [p.name]: v }));
                        setRowErrors(({ [p.name]: _drop, ...rest }) => rest);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRow(p.name);
                        } else if (e.key === 'Escape') {
                          if (rowEdits[p.name] === undefined && !rowErrors[p.name]) return; // nothing to drop: Escape closes the panel
                          e.stopPropagation();
                          delete e.currentTarget.dataset.d2dTyped; // edit dropped: the next Escape closes the panel
                          setRowEdits(({ [p.name]: _drop, ...rest }) => rest);
                          setRowErrors(({ [p.name]: _drop, ...rest }) => rest);
                        }
                      }}
                      onBlur={() => commitRow(p.name)}
                    />
                    {rowErrors[p.name] && <div className="param-row-error">{rowErrors[p.name]}</div>}
                  </td>
                  <td>
                    <strong>{Number.isFinite(p.value) ? Number(p.value.toFixed(doc.settings.precision)) : 'ERR'}</strong>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="mini-btn"
                      title={trFmt('Delete variable {v0}', { v0: p.name }, uiLang)}
                      aria-label={trFmt('Delete variable {v0}', { v0: p.name }, uiLang)}
                      data-testid={`param-var-delete-${p.name}`}
                      onClick={() => deleteVariable(p.name)}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
          <input
            type="text"
            style={{ width: 110 }}
            value={newName}
            aria-label={t(uiLang, 'New variable name', 'Navn på ny variabel')}
            onChange={(e) => {
              setNewName(e.target.value);
              setFormError(null);
            }}
            onKeyDown={escapeNewDraft}
            data-testid="param-new-name"
            placeholder={t(uiLang, 'Name', 'Navn')}
          />
          <input
            type="text"
            style={{ flex: 1 }}
            value={newExpr}
            data-testid="param-new-expr"
            aria-label={t(uiLang, 'New variable value or formula', 'Værdi eller formel for ny variabel')}
            onChange={(e) => {
              setNewExpr(e.target.value);
              setFormError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addVariable();
              } else escapeNewDraft(e);
            }}
            placeholder={t(uiLang, 'e.g. 120 or width/2', 'fx 120 eller bredde/2')}
          />
          <button
            type="button"
            className="btn-primary"
            data-testid="param-set-btn"
            onClick={addVariable}
            title={t(uiLang, 'Add or change the variable', 'Tilføj eller ret variablen')}
          >
            {t(uiLang, '+ Set', '+ Sæt')}
          </button>
        </div>
        {(formError || errors.length > 0) && <div className="param-alert">{[formError, errors.length > 0 ? localizeParamErrors(errors, uiLang) : null].filter(Boolean).join(' | ')}</div>}
        {(() => {
          const offerRule = fixOffer && fixOffer.stamp === rulesStamp ? constraints.find((c) => c.id === fixOffer.removeId) : undefined;
          if (!fixOffer || !offerRule) return null;
          return (
            <div role="alert" className="param-alert">
              <button
                type="button"
                className="mini-btn"
                data-testid="param-remove-conflict-btn"
                // Keep focus in the row: a blur would first re-run the failing edit and log it twice.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (guard()) return;
                  const offer = fixOffer;
                  if (setVariable(offer.name, offer.expression, (msg) => setFormError(msg), [offer.removeId])) {
                    setFormError(null);
                    setRowEdits(({ [offer.name]: _drop, ...rest }) => rest);
                    setRowErrors(({ [offer.name]: _drop, ...rest }) => rest);
                    if (offer.source === 'new') {
                      // Same as a normal "Add": the new-variable box is emptied once the variable exists.
                      setNewName('');
                      setNewExpr('');
                    }
                  }
                }}
              >
                {t(uiLang, 'Remove', 'Fjern')} "{describeConstraint(offerRule, doc, uiLang)}" {t(uiLang, '& set', 'og sæt')} {fixOffer.name} = {fixOffer.expression}
              </button>
            </div>
          );
        })()}

        <div className="prop-section-title" style={{ marginTop: 10 }}>
          {t(uiLang, 'Constraints', 'Bindinger')} ({constraints.length})
        </div>
        {dof && (
          <p className="param-help" data-testid="param-dof-summary">
            {paramMsg(
              'dofSummary',
              { full: dof.fullyConstrainedIds.length, under: dof.underConstrainedIds.length, over: dof.overConstrainedIds.length },
              uiLang,
            )}{' '}
            {paramMsg('dofLegend', undefined, uiLang)}
          </p>
        )}
        {sketchPlan.convertible + sketchPlan.skipped.length > 0 && (
          <div className="warning-box param-sketch-dims" data-testid="param-sketch-dims" role="status">
            <span>
              {sketchPlan.convertible + sketchPlan.skipped.length === 1
                ? trUi('1 sketch dimension only shows on screen and is left out of PDF, DXF and DWG.', uiLang)
                : trFmt('{count} sketch dimensions only show on screen and are left out of PDF, DXF and DWG.', { count: sketchPlan.convertible + sketchPlan.skipped.length }, uiLang)}
              {sketchPlan.skipped.length > 0 && ' ' + sketchDimSkipNote(sketchPlan.skipped, uiLang)}
            </span>
            {sketchPlan.convertible > 0 && (
              <button type="button" className="mini-btn accent" data-testid="param-show-sketch-dims" onClick={showSketchDims}>
                {trUi('Show sketch dimensions as dimensions', uiLang)} ({sketchPlan.convertible})
              </button>
            )}
          </div>
        )}
        {constraints.length === 0 ? (
          <p className="param-help">
            {t(
              uiLang,
              'No constraints yet. Use the Parametric tab: Auto-constrain, a shape rule (e.g. Horizontal) or a dimension (e.g. Length).',
              'Ingen bindinger endnu. Brug fanen Parametrisk: Auto-bind, en formregel (fx Vandret) eller et mål (fx Længde).',
            )}
          </p>
        ) : (
          <>
            <p className="param-help">
              {t(
                uiLang,
                'Click a row to select the constraint on the drawing (Delete removes it). Auto-constrain and "delete all" are on the Parametric tab.',
                'Klik på en række for at markere bindingen på tegningen (Delete fjerner den). Auto-bind og "slet alle" ligger på fanen Parametrisk.',
              )}
            </p>
            <div style={{ maxHeight: 220, overflowY: 'auto' }}>
              <table className="param-table" data-testid="param-constraint-table">
                <thead>
                  <tr>
                    <th>{t(uiLang, 'Constraint', 'Binding')}</th>
                    <th>{t(uiLang, 'On', 'På')}</th>
                    <th aria-label={t(uiLang, 'Delete', 'Slet')} />
                  </tr>
                </thead>
                <tbody>
                  {onlySelection && visibleConstraints.length === 0 && (
                    <tr>
                      <td colSpan={3} className="param-empty">
                        {t(uiLang, 'No constraints on the selected objects. Untick the filter to see all.', 'Ingen bindinger på de valgte objekter. Fjern fluebenet for at se alle.')}
                      </td>
                    </tr>
                  )}
                  {visibleConstraints.map((c) => {
                    const on = [...new Set(c.entityIds)]
                      .map((id) => describeEntity(byId.get(id), uiLang, doc.settings.precision))
                      .join(' + ');
                    const selected = c.id === selectedConstraintId;
                    const status = dof?.conflictingConstraintIds.includes(c.id)
                      ? t(uiLang, ' (conflict)', ' (konflikt)')
                      : dof?.redundantConstraintIds.includes(c.id)
                        ? t(uiLang, ' (redundant)', ' (overflødig)')
                        : '';
                    return (
                      <tr
                        key={c.id}
                        data-testid="param-constraint-row"
                        className={`is-clickable${selected ? ' is-selected' : ''}`}
                        aria-selected={selected}
                        tabIndex={0}
                        onClick={() => onFocusConstraint?.(c.id)}
                        onKeyDown={(e) => {
                          // Only the row itself: Enter/Space on the × button must delete, not select the row.
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            e.nativeEvent.stopImmediatePropagation();
                            onFocusConstraint?.(c.id);
                          }
                        }}
                      >
                        <td>
                          <span className="param-kind-glyph" aria-hidden="true">{KIND_GLYPH[c.kind]}</span>{' '}
                          {constraintKindName(c.kind, uiLang)}
                          {constraintValueText(c, doc)}
                          {status && <span className="param-row-error">{status}</span>}
                        </td>
                        <td>{on}</td>
                        <td>
                          <button
                            type="button"
                            className="mini-btn"
                            title={t(uiLang, 'Delete this constraint', 'Slet denne binding')}
                            aria-label={`${t(uiLang, 'Delete', 'Slet')} ${describeConstraint(c, doc, uiLang)}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (guard()) return;
                              onCommitDoc((d) => ({ ...d, constraints: (d.constraints ?? []).filter((x) => x.id !== c.id) }), true, { skipConstraintSolve: true });
                              onLog([`CONSTRAINT: ${t(uiLang, 'Removed', 'Fjernede')} "${describeConstraint(c, doc, uiLang)}".`]);
                            }}
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <label className="check-inline" style={{ marginTop: 4, fontSize: 11 }}>
              <input
                type="checkbox"
                checked={onlySelection}
                onChange={(e) => {
                  setOnlySelection(e.target.checked);
                  setFocusIds(null); // toggling returns to the plain "selected objects" filter
                }}
              />
              {focusIds
                ? t(uiLang, 'Only the rules hidden behind "+N"', 'Kun reglerne skjult bag "+N"')
                : t(uiLang, 'Only constraints on the selected objects', 'Kun bindinger på de valgte objekter')}
            </label>
          </>
        )}
      </div>
      <div className="modal-footer">
        {constraints.length > 0 && (
          <button
            type="button"
            className="btn-secondary"
            title={t(uiLang, 'Re-solve every constraint in the drawing', 'Regn alle bindinger i tegningen om')}
            onClick={() => {
              if (guard()) return;
              // Verified solve: refuses to claim satisfied if any parameter, geometry or displayed dimension disagrees.
              const res = verifyAndSolveAll(doc, uiLang);
              if (res.rolledBack) {
                setFormError(res.message);
                onLog([`SOLVER: ${res.message}`]);
                return;
              }
              onCommitDoc(() => res.doc, true, { skipConstraintSolve: true });
              if (!res.ok) {
                setFormError(res.message);
                onLog([`SOLVER: ${res.message}`]);
                return;
              }
              setFormError(null);
              onLog([`SOLVER: ${res.message}`]);
            }}
          >
            {t(uiLang, 'Re-solve all', 'Regn alt om')}
          </button>
        )}
        <button type="button" className="btn-primary" onClick={onClose}>
          {t(uiLang, 'Close', 'Luk')}
        </button>
      </div>
      <ConfirmDialog request={confirmReq} onDismiss={() => setConfirmReq(null)} />
    </>
  );
};
