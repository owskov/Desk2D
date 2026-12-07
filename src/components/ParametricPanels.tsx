import React, { useEffect, useMemo, useState } from 'react';
import {
  type AppLanguage,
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
import {
  analyzeParametricDof,
  constraintKindHelp,
  constraintKindName,
  constraintValueText,
  describeConstraint,
  describeEntity,
  getConstraintEntityBounds,
  type InteractiveConstraintPickSpec,
  isEntityCompatibleWithConstraint,
  paramMsg,
  anchorsForConstraints,
  resolveParameters,
  solveConstraints,
  solveConstraintsSafe,
  tryApplyConstraintSafely,
  validateConstraintEntities,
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
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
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

const t = (lang: AppLanguage, en: string, da: string) => (lang === 'da' ? da : en);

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
  const [expr, setExpr] = useState('100');
  const [paramName, setParamName] = useState('');
  const [overwriteExistingParam, setOverwriteExistingParam] = useState(false);
  const [error, setError] = useState<{ message: string; removableId?: string } | null>(null);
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
        warn = t(uiLang, `${skippedLocked} selected object(s) are on a locked layer.`, `${skippedLocked} valgt(e) objekt(er) ligger på et låst lag.`);
      } else if (slice.length === 0 && skippedHidden > 0) {
        warn = t(uiLang, `${skippedHidden} selected object(s) are on a hidden layer.`, `${skippedHidden} valgt(e) objekt(er) ligger på et skjult lag.`);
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

  const canApplyDirect =
    compatibleEntities.length >= bounds.min && validateConstraintEntities(compatibleEntities, cat, activeKind, true).ok;
  const deadEndMutant =
    typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' &&
    __FREE2DCAD_MUTANT_HARNESS__ &&
    isMutantActive('M16_CONSTRAINT_DEADEND_DISABLED');

  const blockedReason = (): string | null => {
    if (doc.activeTraceId) return t(uiLang, 'Exit Trace review mode first.', 'Afslut Trace-gennemgang først.');
    if (activeBeditBlock) {
      return t(uiLang, `Close the Block Editor ("${activeBeditBlock}") first.`, `Luk blok-editoren ("${activeBeditBlock}") først.`);
    }
    return null;
  };

  const dimSpec = () =>
    cat === 'dimensional'
      ? {
          expression: expr.trim() || '50',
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
      else setError({ message: compatibilityWarning ?? t(uiLang, `Select ${bounds.min} object(s) first.`, `Vælg ${bounds.min} objekt(er) først.`) });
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
      setError({ message, removableId: outcome.removableIds?.[0] });
      onLog([`CONSTRAINT: ${message}`]);
      return;
    }
    setError(null);
    const solvedDoc = outcome.doc;
    onCommitDoc(() => solvedDoc, true);
    onLog([
      `CONSTRAINT: ${t(uiLang, 'Added', 'Tilføjede')} "${constraintKindName(activeKind, uiLang)}" ${t(uiLang, 'and solved', 'og regnede om')}.`,
    ]);
    onClose();
  };

  const kinds: ReadonlyArray<ParametricConstraint['kind']> = cat === 'geometric' ? GEOM_KINDS : DIM_KINDS;
  const removable = error?.removableId ? (doc.constraints ?? []).find((c) => c.id === error.removableId) : undefined;
  const need = Math.max(1, bounds.min - preseedIds.length);
  const countText =
    bounds.min === bounds.max
      ? t(uiLang, `${bounds.min} object(s)`, `${bounds.min} objekt(er)`)
      : t(uiLang, `${bounds.min}–${bounds.max} objects`, `${bounds.min}–${bounds.max} objekter`);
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
          {canApplyDirect
            ? t(uiLang, `Ready: ${compatibleIds.length} selected object(s) fit.`, `Klar: ${compatibleIds.length} valgt(e) objekt(er) passer.`)
            : t(uiLang, 'Pick the objects on the drawing next.', 'Vælg objekterne på tegningen bagefter.')}
        </p>

        {cat === 'dimensional' && (
          <div className="grid-2" style={{ gap: 6 }}>
            <label>
              {t(uiLang, 'Value', 'Værdi')}
              <input
                type="text"
                value={expr}
                data-testid="constraint-value-input"
                list="param-name-suggestions"
                onChange={(e) => {
                  setExpr(e.target.value);
                  setError(null);
                }}
                placeholder={t(uiLang, 'e.g. 100, width or width/2', 'fx 100, bredde eller bredde/2')}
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
                placeholder={t(uiLang, 'e.g. width', 'fx width / bredde')}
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
                  {t(uiLang, 'Set', 'Sæt')} <code>{existingParam.name}</code> = "{expr.trim() || '50'}"{' '}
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
              ? t(uiLang, `Apply to ${compatibleIds.length} selected`, `Anvend på ${compatibleIds.length} valgte`)
              : t(uiLang, `Pick ${need} Object${need > 1 ? 's' : ''} on Canvas →`, `Vælg ${need} objekt${need > 1 ? 'er' : ''} på tegningen →`)}
        </button>
      </div>
    </>
  );
};

/* ------------------------------------------------------------------------------------------------ */
/* Parameters & constraints (PARAMETERS)                                                             */
/* ------------------------------------------------------------------------------------------------ */

export const ParametersPanel: React.FC<ParametricPanelProps> = ({
  doc,
  uiLang,
  selectedConstraintId,
  onClose,
  onCommitDoc,
  onLog,
  onFocusConstraint,
}) => {
  const params = doc.parameters ?? [];
  const constraints = doc.constraints ?? [];
  const { resolved, errors } = useMemo(() => resolveParameters(params), [params]);
  const [newName, setNewName] = useState('');
  const [newExpr, setNewExpr] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [rowEdits, setRowEdits] = useState<Record<string, string>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [onlySelected, setOnlySelected] = useState(false);

  const usage = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of constraints) {
      const text = `${c.expression ?? ''} ${c.parameterName ?? ''}`;
      for (const p of params) if (new RegExp(`\\b${p.name}\\b`).test(text)) map.set(p.name, (map.get(p.name) ?? 0) + 1);
    }
    return map;
  }, [constraints, params]);

  /** Set (add or change) a variable and re-solve with the minimal-change solver; the panel stays open. */
  const setVariable = (name: string, expression: string, onError: (msg: string) => void): boolean => {
    if (doc.activeTraceId) {
      onError(t(uiLang, 'Exit Trace review mode first.', 'Afslut Trace-gennemgang først.'));
      return false;
    }
    const clean = name.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(clean)) {
      onError(t(uiLang, 'Name: letters, digits or _ (start with a letter), e.g. width.', 'Navn: bogstaver, tal eller _ (start med et bogstav), fx bredde.'));
      return false;
    }
    const exprClean = expression.trim() || '0';
    const existing = params.find((p) => p.name === clean);
    const candidate: UserParameter[] = existing
      ? params.map((p) => (p.name === clean ? { ...p, expression: exprClean } : p))
      : [...params, { name: clean, expression: exprClean, value: 0 }];
    const validation = resolveParameters(candidate);
    if (validation.errors.length > 0) {
      onError(validation.errors.join(' | '));
      return false;
    }
    // Anchor the first object of every dimension that uses the variable, so only the driven side moves.
    const nameRe = new RegExp(`\\b${clean}\\b`);
    const driven = constraints.filter(
      (c) => c.category === 'dimensional' && (nameRe.test(c.expression ?? '') || c.parameterName === clean),
    );
    const solved = solveConstraintsSafe(
      { ...doc, parameters: validation.resolved },
      driven.length > 0 ? { minimalChange: anchorsForConstraints(driven) } : undefined,
    );
    if (solved.rolledBack || !Number.isFinite(solved.maxError) || (solved.totalCount > 0 && !solved.converged && solved.maxError > 0.5)) {
      const msg =
        solved.warning ??
        t(uiLang, `Could not satisfy the constraints with ${clean} = ${exprClean}; drawing left unchanged.`, `Bindingerne kan ikke opfyldes med ${clean} = ${exprClean}; tegningen er uændret.`);
      onError(msg);
      onLog([`PARAMETERS: ${msg}`]);
      return false;
    }
    const solvedDoc = solved.doc;
    onCommitDoc(() => solvedDoc, true);
    onLog([`PARAMETERS: ${clean} = ${exprClean} ${t(uiLang, '— drawing updated.', '— tegningen er opdateret.')}`]);
    return true;
  };

  const addVariable = () => {
    if (
      setVariable(newName, newExpr, (msg) => setFormError(msg))
    ) {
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

  const deleteVariable = (name: string) => {
    const used = usage.get(name) ?? 0;
    if (used > 0) {
      const ok = window.confirm(
        t(
          uiLang,
          `"${name}" is used by ${used} constraint(s). Delete it anyway? Those dimensions keep their last value.`,
          `"${name}" bruges af ${used} binding(er). Slet alligevel? Målene beholder deres sidste værdi.`,
        ),
      );
      if (!ok) return;
    }
    const value = resolved.find((p) => p.name === name)?.value;
    onCommitDoc(
      (d) => ({
        ...d,
        parameters: (d.parameters ?? []).filter((x) => x.name !== name),
        // Freeze dimensions that referenced the variable at their current value instead of breaking them.
        constraints: (d.constraints ?? []).map((c) =>
          c.category === 'dimensional' && (c.expression?.trim() === name || c.parameterName === name) && value !== undefined
            ? { ...c, expression: String(value), targetValue: value, parameterName: undefined }
            : c,
        ),
      }),
      true,
    );
    onLog([`PARAMETERS: ${t(uiLang, 'Deleted variable', 'Slettede variablen')} ${name}.`]);
  };

  const dof = useMemo(() => (constraints.length > 0 ? analyzeParametricDof(doc) : null), [doc, constraints.length]);
  const visibleConstraints = onlySelected
    ? constraints.filter((c) => c.id === selectedConstraintId)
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
                          e.stopPropagation();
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
                      title={t(uiLang, `Delete variable ${p.name}`, `Slet variablen ${p.name}`)}
                      aria-label={t(uiLang, `Delete variable ${p.name}`, `Slet variablen ${p.name}`)}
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
              }
            }}
            placeholder={t(uiLang, 'Value or formula, e.g. 120 or width * 0.5', 'Værdi eller formel, fx 120 eller bredde * 0.5')}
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
        {(formError || errors.length > 0) && <div className="param-alert">{[formError, ...errors].filter(Boolean).join(' | ')}</div>}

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
                  {visibleConstraints.map((c) => {
                    const byId = new Map(doc.entities.map((e) => [e.id, e]));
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
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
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
                              onCommitDoc((d) => ({ ...d, constraints: (d.constraints ?? []).filter((x) => x.id !== c.id) }), true);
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
              <input type="checkbox" checked={onlySelected} onChange={(e) => setOnlySelected(e.target.checked)} />
              {t(uiLang, 'Only the selected constraint', 'Kun den markerede binding')}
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
              const res = solveConstraints(doc);
              onCommitDoc(() => res.doc, true);
              onLog([
                `SOLVER: ${res.satisfiedCount}/${res.totalCount} ${t(uiLang, 'constraints satisfied', 'bindinger opfyldt')}.`,
              ]);
            }}
          >
            {t(uiLang, 'Re-solve all', 'Regn alt om')}
          </button>
        )}
        <button type="button" className="btn-primary" onClick={onClose}>
          {t(uiLang, 'Close', 'Luk')}
        </button>
      </div>
    </>
  );
};
