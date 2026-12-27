import React, { useMemo, useState } from 'react';
import { describeBlockContents, type BlockDefinition, type CadUnit } from '@core/index';
import { nestedBlocks, previewBlock } from '@export/myBlocks';
import { formatUi } from '../libs/core/i18n';
import { SymbolSvgPreview } from './SymbolPreview';
import { useUiI18n } from './UiLanguageContext';

/** Catalog context of the My Blocks texts (mine-blokke-valg-01). */
export const MB = 'myblocks';

/** Rows above this get a filter box; previews are drawn for at most this many shown rows. */
const FILTER_FROM = 8;
const PREVIEW_ROWS = 60;

export interface BlockChecklistProps {
  /** Block names to choose from, in the order shown. */
  names: readonly string[];
  /** The blocks the names come from (the drawing's, or a file's), so nested blocks show in the previews. */
  blocks: Readonly<Record<string, BlockDefinition>>;
  unit: CadUnit;
  checked: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  /** A short note after the name (e.g. "Already in My Blocks"); `tone` warn marks a choice the user must make. */
  note?: (name: string) => { text: string; tone?: 'warn' } | null;
  /** Rows that cannot be ticked (e.g. already saved exactly like this). */
  isDisabled?: (name: string) => boolean;
  legend: string;
  testId: string;
}

/**
 * One list of blocks with check boxes, used wherever the user chooses blocks: saving drawing blocks to My Blocks
 * (Symbol Library) and fetching blocks from another file (INSERT). The blocks each one holds come along with it.
 */
export const BlockChecklist: React.FC<BlockChecklistProps> = ({ names, blocks, unit, checked, onChange, note, isDisabled, legend, testId }) => {
  const { tr, lang } = useUiI18n();
  const [filter, setFilter] = useState('');
  const q = filter.trim().toLowerCase();
  const shown = useMemo(() => (q ? names.filter((n) => n.toLowerCase().includes(q)) : names), [names, q]);
  const tickable = shown.filter((n) => !isDisabled?.(n));
  const previews = useMemo(() => {
    const out = new Map<string, BlockDefinition>();
    for (const n of shown.slice(0, PREVIEW_ROWS)) {
      const block = blocks[n];
      if (!block) continue;
      out.set(n, previewBlock({ id: n, name: n, unit, savedAt: '', block, nested: nestedBlocks(blocks, n), layers: [] }));
    }
    return out;
  }, [shown, blocks, unit]);
  const set = (name: string, on: boolean) => {
    const next = new Set(checked);
    if (on) next.add(name);
    else next.delete(name);
    onChange(next);
  };
  return (
    <fieldset className="block-checklist" data-testid={testId}>
      <legend>{legend}</legend>
      <div className="block-checklist-tools">
        {names.length > FILTER_FROM && (
          <input
            type="search"
            className="block-checklist-filter"
            data-testid={`${testId}-filter`}
            aria-label={tr('Find a block by name', MB)}
            placeholder={tr('Find a block by name', MB)}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        )}
        <button
          type="button"
          className="mini-btn"
          data-testid={`${testId}-all`}
          disabled={tickable.length === 0 || tickable.every((n) => checked.has(n))}
          onClick={() => onChange(new Set([...checked, ...tickable]))}
        >
          {q ? tr('Tick all shown', MB) : tr('Tick all', MB)}
        </button>
        <button type="button" className="mini-btn" data-testid={`${testId}-none`} disabled={checked.size === 0} onClick={() => onChange(new Set())}>
          {tr('Untick all', MB)}
        </button>
      </div>
      <ul className="block-checklist-rows">
        {shown.map((n) => {
          const block = blocks[n];
          const inner = Object.keys(nestedBlocks(blocks, n)).length;
          const info = note?.(n) ?? null;
          const disabled = Boolean(isDisabled?.(n));
          const preview = previews.get(n);
          return (
            <li key={n}>
              <label className={`block-checklist-row${disabled ? ' disabled' : ''}`}>
                <input
                  type="checkbox"
                  data-testid={`${testId}-check`}
                  data-block={n}
                  checked={checked.has(n) && !disabled}
                  disabled={disabled}
                  onChange={(e) => set(n, e.target.checked)}
                />
                {preview ? <SymbolSvgPreview block={preview} height={28} /> : <span className="block-checklist-nopreview" aria-hidden="true" />}
                <span className="block-checklist-text">
                  <strong>{n}</strong>
                  <span className="block-checklist-meta">
                    {block ? describeBlockContents(block, lang) : ''}
                    {inner > 0 && ` · ${inner === 1 ? tr('holds 1 block', MB) : formatUi(tr('holds {count} blocks', MB), { count: inner })}`}
                  </span>
                  {info && <span className={`block-checklist-note${info.tone === 'warn' ? ' warn' : ''}`}>{info.text}</span>}
                </span>
              </label>
            </li>
          );
        })}
        {shown.length === 0 && <li className="block-checklist-empty">{formatUi(tr('No block is called “{query}”.', MB), { query: filter.trim() })}</li>}
      </ul>
    </fieldset>
  );
};
