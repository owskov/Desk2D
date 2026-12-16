import React, { useRef, useState } from 'react';
import type { FileTabSummary } from './FileActionsDialogs';

export type ChatDrawing = Pick<FileTabSummary, 'tabId' | 'displayFileName'>;

interface Props {
  drawings: ChatDrawing[];
  active?: string;
  members?: ReadonlySet<string>;
  locked: boolean;
  apply: (ids?: Set<string>) => void;
  t: (da: string, en: string) => string;
}

export function AgentDrawingPicker({ drawings, active, members, locked, apply, t }: Props) {
  const [selection, select] = useState<Set<string>>();
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!selection) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!picker.current?.contains(event.target as Node)) select(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      select(undefined);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [selection]);
  const close = () => { select(undefined); trigger.current?.focus(); };
  const shared = active && members?.has(active);
  const paused = members?.size === 0;
  const name = drawings.find(d => d.tabId === active)?.displayFileName;
  const label = t('Tegninger', 'Drawings');
  const summary = paused ? t('Ingen · Vælg…', 'None · Select…')
    : shared && members ? t('Fælles chat', 'Shared chat') + ' · ' + members.size + '/' + drawings.length
    : t('Egen chat', 'Separate chat') + ' · 1/' + drawings.length;
  return <div ref={picker} className="local-picker" onBlur={e => {
    // Clicking a label first blurs the trigger with no related target.
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) select(undefined);
  }}>
    <button ref={trigger} data-testid="local-drawings" disabled={locked} aria-expanded={!!selection}
      title={name} onClick={() => select(selection ? undefined : new Set(members ?? (active ? [active] : [])))}>
      <span>{label}</span><span className="local-context">{summary}</span>▾
    </button>
    {selection && <div role="group" aria-label={label} className="local-picker-list agent-notice" data-testid="local-drawing-list">
      <strong>{members ? t('Fælles chat', 'Shared chat') : t('Del denne chat med', 'Share this chat with')}</strong>
      <div className="local-row">
        <button onClick={() => select(new Set(drawings.map(d => d.tabId)))}>{t('Alle', 'All')}</button>
        <button onClick={() => select(new Set())}>{t('Ingen', 'None')}</button>
        {members && <button onClick={() => { close(); apply(undefined); }}>{t('Adskil chats', 'Separate chats')}</button>}
      </div>
      <div className="local-picker-items">
        {drawings.map(({ tabId: id, displayFileName: name }, index) => <label key={id} aria-current={id === active}>
          <input type="checkbox" checked={selection.has(id)} onChange={e => {
            const next = new Set(selection);
            if (e.target.checked) next.add(id); else next.delete(id);
            select(next);
          }}/>
          <span>{index + 1}. {name}</span>
          {id === active && <small>{t('Aktiv', 'Active')}</small>}
        </label>)}
      </div>
      <small>{!selection.size
        ? t('Chatten sættes på pause, til du vælger en tegning.', 'Chat pauses until you select a drawing.')
        : t('Valgte faner deler historik. Nye opgaver gælder den aktive tegning. Andre faner har egen chat.',
          'Selected tabs share history. New tasks use the active drawing. Other tabs keep separate chats.')}</small>
      <div className="local-row">
        <button onClick={close}>{t('Annullér', 'Cancel')}</button>
        <button className="local-primary" onClick={() => { close(); apply(selection); }}>{t('Anvend', 'Apply')}</button>
      </div>
    </div>}
  </div>;
}
