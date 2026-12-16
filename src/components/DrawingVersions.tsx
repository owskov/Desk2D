import React, { useEffect, useRef, useState } from 'react';
import { getTauriInvoke, historyGiB } from '@core/index';
import { useUiI18n } from './UiLanguageContext';

interface Version {
  id: string;
  time: number;
  name: string;
  size: number;
  original: boolean;
}

export function DrawingVersions({da, close, open, autosave}: {
  da: boolean; close: () => void; open: (id: string) => void; autosave?: () => void;
}) {
  const { tr } = useUiI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const [versions, setVersions] = useState<Version[]>();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(historyGiB);
  const [error, setError] = useState('');
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    const invoke = getTauriInvoke()!;
    void invoke('drawing_versions').then(list => setVersions(list as Version[]))
      .catch(() => setError(tr("Cannot read drawing history.")));
    return () => node.close();
  }, [da]);
  const filtered = versions?.filter(v => v.name.toLowerCase().includes(query.toLowerCase()));
  return <dialog ref={ref} className="drawing-versions" aria-labelledby="history-title"
    onCancel={close} onKeyDown={e => e.stopPropagation()}>
    <header>
      <h2 id="history-title">{tr("Restore previous version")}</h2>
      <button type="button" onClick={close}>{tr("Close")}</button>
    </header>
    <p>{tr("Open a copy in a new tab. Your current file stays unchanged.")}</p>
    <input type="search" autoFocus aria-label={tr("File name")}
      placeholder={tr("Find a drawing")} value={query} onChange={e => setQuery(e.target.value)} />
    {error && <p role="alert">{error}</p>}
    <div className="drawing-versions-list">
      {!error && !versions && <p>{tr("Loading…")}</p>}
      {filtered?.length === 0 && <p>{tr("No saved versions found.")}</p>}
      {filtered?.map(v => <button key={v.id} type="button" onClick={() => open(v.id)}>
        <span><strong>{v.name}</strong><br />{new Date(v.time).toLocaleString(da ? 'da-DK' : undefined)}
          {' · '}{Math.ceil(v.size / 1024).toLocaleString()} {tr("KiB")}
          {v.original && (tr(" · Oldest copy"))}</span>
        <span>{tr("Open copy")}</span>
      </button>)}
    </div>
    <p>{tr("Previous files are kept locally for up to 30 days. Limits are applied on the next save.")}</p>
    <footer>
      <label>{tr("Storage limit ")}
        <select value={limit} onChange={e => {
          try {
            localStorage.setItem('desk2d.recoveryGiB', e.target.value);
            setLimit(Number(e.target.value));
          } catch { setError(tr("Cannot change the limit.")); }
        }}>{[1, 4, 10, 20].map(n => <option value={n} key={n}>{n} {tr("GiB")}</option>)}</select>
      </label>
      {autosave && <button type="button" onClick={autosave}>{tr("Restore Autosave")}</button>}
    </footer>
  </dialog>;
}
