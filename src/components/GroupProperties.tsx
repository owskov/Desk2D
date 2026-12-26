import React, { useEffect, useMemo, useState } from 'react';
import type { CadDocument, CadEntity } from '@core/types';
import type { AppLanguage } from '@core/i18n';
import { trFmt } from '@core/i18n';
import { checkGroupName, groupMemberCounts, groupMemberIds, groupName, renameGroup, type GroupNameProblem } from '@core/drawingGroups';
import { useUiI18n } from './UiLanguageContext';

/** Why the typed name was not used, in the user's language (nothing was changed). */
export function groupNameProblemText(problem: GroupNameProblem, lang: AppLanguage): string {
  switch (problem.kind) {
    case 'taken':
      return trFmt('There is already a group named "{name}". Nothing was changed.', { name: problem.name }, lang);
    case 'invalid':
      return trFmt('A group name cannot start with * or contain these characters: {chars}. Nothing was changed.', { chars: problem.chars }, lang);
    case 'long':
      return trFmt('A group name can have at most {max} characters. Nothing was changed.', { max: 255 }, lang);
    default:
      return trFmt('Type a name for the group. Nothing was changed.', {}, lang);
  }
}

/**
 * gruppe-navn-01: the group of the selection in Properties. One group: its name (editable) and number of objects,
 * and how to pick one of its objects. Several groups: how many, with their names.
 */
export const GroupProperties: React.FC<{
  doc: CadDocument;
  selected: readonly CadEntity[];
  uiLang: AppLanguage;
  disabled?: boolean;
  onUpdateDoc?: (patch: (d: CadDocument) => CadDocument) => void;
  onSelectIds: (ids: Set<string>) => void;
  /** The name field (a text field that saves on Enter or when left; Esc keeps the old name). */
  renderNameField: (props: { value: string; onCommit: (v: string) => void; placeholder: string; ariaLabel: string }) => React.ReactNode;
}> = ({ doc, selected, uiLang, disabled, onUpdateDoc, onSelectIds, renderNameField }) => {
  const { tr } = useUiI18n();
  const [problem, setProblem] = useState<string | null>(null);
  const picked = useMemo(() => {
    const byGroup = new Map<string, number>();
    let loose = 0;
    for (const e of selected) {
      if (e.groupId) byGroup.set(e.groupId, (byGroup.get(e.groupId) ?? 0) + 1);
      else loose++;
    }
    return { byGroup, loose };
  }, [selected]);
  const counts = useMemo(
    () => (picked.byGroup.size ? groupMemberCounts({ entities: doc.entities, layouts: doc.layouts } as CadDocument) : null),
    [picked.byGroup.size, doc.entities, doc.layouts],
  );
  const only = picked.byGroup.size === 1 ? [...picked.byGroup.keys()][0] : null;
  useEffect(() => setProblem(null), [only]);
  if (!counts || picked.byGroup.size === 0) return null;
  const title = <div className="prop-section-title">{tr('Group', 'groupname')}</div>;
  if (only) {
    const total = counts.get(only) ?? 0;
    const inSelection = picked.byGroup.get(only) ?? 0;
    const name = groupName(doc, only);
    const whole = inSelection >= total && picked.loose === 0;
    return (
      <div className="prop-section" data-testid="props-group">
        {title}
        <div className="prop-row">
          <label>{tr('Name')}</label>
          {disabled || !onUpdateDoc ? (
            <strong data-testid="props-group-name">{name || tr('No name')}</strong>
          ) : (
            renderNameField({
              value: name,
              placeholder: tr('No name'),
              ariaLabel: tr('Group name'),
              onCommit: (typed) => {
                const p = checkGroupName(doc, typed, only);
                if (p) {
                  setProblem(groupNameProblemText(p, uiLang));
                  return;
                }
                setProblem(null);
                onUpdateDoc((d) => renameGroup(d, only, typed));
              },
            })
          )}
        </div>
        {problem && <p className="prop-hint" role="alert" data-testid="props-group-problem" style={{ color: 'var(--amber)' }}>{problem}</p>}
        <div className="prop-kv" data-testid="props-group-count">
          <span>{tr('Objects in group')}</span>
          <strong>{inSelection < total ? trFmt('{n} of {total} selected', { n: inSelection, total }, uiLang) : total}</strong>
        </div>
        {whole ? (
          <p className="prop-hint" data-testid="props-group-hint">
            {tr('To select one object of the group, click it again or double-click it. It stays in the group.')}
          </p>
        ) : inSelection < total ? (
          <button
            type="button"
            className="mini-btn"
            data-testid="props-group-select-all"
            onClick={() => onSelectIds(new Set([...selected.map((e) => e.id), ...groupMemberIds(doc, only)]))}
          >
            {tr('Select the whole group')}
          </button>
        ) : null}
      </div>
    );
  }
  const names = [...picked.byGroup.keys()].map((gid) => groupName(doc, gid) || tr('No name'));
  return (
    <div className="prop-section" data-testid="props-group">
      {title}
      <div className="prop-kv" data-testid="props-group-many">
        <span>{trFmt('{n} groups selected', { n: names.length }, uiLang)}</span>
        <strong>{names.slice(0, 4).join(', ')}{names.length > 4 ? ', …' : ''}</strong>
      </div>
      <p className="prop-hint">{tr('Select one group to see or change its name.')}</p>
    </div>
  );
};
