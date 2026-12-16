import React, { useEffect, useState } from 'react';
import { useUiI18n } from './UiLanguageContext';

const limit = 12000;

export async function referenceText(file: File) {
  if (file.size > 12 * 1024 * 1024) throw new Error('Max 12 MB');
  let text = '';
  if (/\.pdf$/i.test(file.name)) {
    const { importPdfToCadDocument } = await import('../libs/export/pdfImporter');
    const { doc } = await importPdfToCadDocument(await file.arrayBuffer());
    text = doc.entities.flatMap(e => e.type === 'text' ? [e.text] : []).join(' ');
  } else if (/\.(txt|md|csv)$/i.test(file.name)) text = await file.text();
  if (!text.trim()) throw new Error('No readable text. Attach an image or paste the text.');
  if (text.length > 2000000) throw new Error('Max 2,000,000 characters. Select a smaller document.');
  return text;
}

type Entry = { name: string; text: string; modified: number };
async function library<T>(action: (store: IDBObjectStore) => IDBRequest<T>, write = false): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('desk2d-assistant-references', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('library', { keyPath: 'name' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('library', write ? 'readwrite' : 'readonly');
      const req = action(tx.objectStore('library'));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error ?? req.error);
    });
  } finally { db.close(); }
}

export function AgentLibrary({ t, close }: { t: (da:string, en:string) => string; close(excerpt?: string): void }) {
  const { tr } = useUiI18n();
  const [names, setNames] = useState<string[]>([]);
  const [entry, setEntry] = useState<Entry>();
  const [busy, setBusy] = useState(false);
  const [notice, report] = useState<'' | 'storage' | 'limit' | 'empty' | 'updated' | { ok: number; skipped: number }>('');
  const status = typeof notice === 'object'
    ? t('Tilføjet','Added') + ' ' + notice.ok + ' · ' + t('Dubletter eller ulæselige filer','Duplicates or unreadable files') + ' ' + notice.skipped
    : notice === 'storage' ? t(
      'Kan ikke åbne det lokale bibliotek. Kontrollér lagerplads og adgang til appens data. Prøv igen, eller vedhæft filen direkte med PDF +.',
      'Cannot access the local library. Check free space and app storage permissions. Retry or attach the file directly with PDF +.')
    : notice === 'limit' ? t('Vælg højst 50 filer ad gangen.', 'Choose at most 50 files at once.')
    : notice === 'empty' ? t('Ingen resultater','No matches')
    : notice === 'updated' ? t('Opdateret','Updated') : '';
  const [query, search] = useState('');
  const [position, move] = useState(0);
  const [excerpt, edit] = useState('');
  const storageError = () => report('storage');
  const refresh = async () => setNames((await library(s => s.getAllKeys())).map(String));
  useEffect(() => { void refresh().catch(storageError); }, []);
  const select = (e?: Entry, index = 0) => {
    setEntry(e); move(index); edit(e?.text.slice(index,index+limit) ?? ''); report('');
  };
  const importFiles = async (files: File[]) => {
    setBusy(true);
    let ok = 0, skipped = 0;
    try {
      const choices = files.filter(f => /\.(pdf|txt|md|csv)$/i.test(f.name));
      if (choices.length > 50) return report('limit');
      for (const file of choices) {
        try {
          const item = { name: file.webkitRelativePath || file.name, modified: file.lastModified, text: await referenceText(file) };
          await library(s => s.add(item), true);
          if (!ok) select(item);
          ok++;
        } catch { skipped++; }
      }
      await refresh();
      report({ ok, skipped });
    } finally { setBusy(false); }
  };
  const find = () => {
    if (!entry || !query.trim()) return;
    const text = entry.text.toLowerCase(), term = query.toLowerCase();
    let index = text.indexOf(term,position + 1);
    if (index < 0) index = text.indexOf(term);
    if (index < 0) report('empty');
    else select(entry,index);
  };
  return <section className="agent-editor" onKeyDown={e => { if (!busy && e.key === 'Escape') close(); e.stopPropagation(); }}>
    <div className="local-row"><strong>{t('Referencebibliotek','Reference library')}</strong><button autoFocus disabled={busy} onClick={() => close()}>{t('Luk','Close')}</button></div>
    <small>{t('Her gemmes en lokal tekstkopi. Kun det uddrag, du vælger og sender, deles med udbyderen. Kontrollér udgave og brugsret.', 'Stores a local text copy. Only the excerpt you attach and send is shared with the provider. Check the edition and usage rights.')}</small>
    <div className="local-row">{[false,true].map(folder => <label key={String(folder)} className="local-image">
      + {folder ? t('Mappe','Folder') : t('Dokumenter','Documents')}
      <input type="file" multiple disabled={busy} data-testid={folder ? 'library-folder' : 'library-files'}
        {...(folder ? { webkitdirectory: '' } : {})} accept=".pdf,.txt,.md,.csv" onChange={e => {
          const files = Array.from(e.target.files ?? []); e.target.value = '';
          void importFiles(files).catch(storageError);
        }}/></label>)}</div>
    <small>{tr("PDF · TXT · MD · CSV · 12 MB")}</small>
    <label>{t('Dokument','Document')}
      <select value={entry?.name ?? ''} disabled={busy} onChange={e => {
        const name = e.target.value; search('');
        if (!name) return select();
        setBusy(true);
        void library<Entry>(s => s.get(name)).then(v => select(v)).catch(storageError).finally(() => setBusy(false));
      }}><option value="">{t('Vælg','Choose')}…</option>{names.map(n => <option key={n}>{n}</option>)}</select></label>
    {entry && <>
      <small>{t('Fil ændret','File modified')} · {new Date(entry.modified).toLocaleDateString()} · {entry.text.length} {t('tegn','characters')}</small>
      <div className="local-row"><input placeholder={t('Find i teksten','Find in text')} value={query} onChange={e => search(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') find(); }}/><button onClick={find}>{t('Find næste','Find next')}</button></div>
      <label>{t('Redigér uddraget før deling','Edit the excerpt before sharing')} · {excerpt.length}/{limit}
        <textarea data-testid="library-excerpt" rows={8} value={excerpt} maxLength={limit} onChange={e => edit(e.target.value)}/></label>
      <div className="local-row"><button disabled={busy || !position} onClick={() => select(entry,Math.max(0,position-limit))}>←</button>
        {position+1}–{Math.min(position+limit,entry.text.length)}
        <button disabled={busy || position+limit >= entry.text.length} onClick={() => select(entry,position+limit)}>→</button></div>
      <small>{t('PDF-tekst kan mangle tabeller og symboler. Kontrollér mod originalen.', 'PDF text can omit tables and symbols. Check against the original.')}</small>
    </>}
    {status && <small role="status">{status}</small>}
    <button disabled={busy} onClick={() => void refresh().then(() => report('updated')).catch(storageError)}>{t('Opdatér','Refresh')}</button>
    {entry && <div className="local-row"><button className="local-primary" data-testid="library-attach" disabled={busy || !excerpt.trim()}
      onClick={() => close(entry.name.split('/').pop() + ' · ' + t('uddrag','excerpt') + '\n' + excerpt)}>{t('Vedhæft uddrag','Attach excerpt')}</button>
      <button disabled={busy} onClick={() => {
        setBusy(true);
        void library(s => s.delete(entry.name),true).then(() => { select(); return refresh(); }).catch(storageError).finally(() => setBusy(false));
      }}>{t('Fjern kopi','Remove copy')}</button></div>}
  </section>;
}
