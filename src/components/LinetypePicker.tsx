import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  LINETYPE_CHOICES,
  LINETYPE_DASHES,
  linetypeLabel,
  type LinetypeChoiceState,
  type LinetypeName,
} from '@core/index';
import { useUiI18n } from './UiLanguageContext';
import { isRibbonInventoryMode, requestRibbonReveal } from './ribbonReveal';

/**
 * Home › Layers & Blocks › Linetype (stregtype-indgang-01): the one place on the Ribbon to make a line dashed.
 * The button shows the linetype in use and who it is for; the list draws each linetype with its name.
 * With objects selected the choice changes them, with nothing selected it applies to the next lines.
 */

// LINETYPE / LT on the command line opens the list: a one-shot request. When Home is not the open tab, the picker
// mounts a moment later and takes a request that is still fresh.
let openRequest = 0;
let openRequestAt = -Infinity;
const OPEN_REQUEST_FRESH_MS = 2000;
const openListeners = new Set<() => void>();
export function requestLinetypePicker(): void {
  openRequest++;
  openRequestAt = typeof performance !== 'undefined' ? performance.now() : 0;
  for (const fn of openListeners) fn();
}
/** LINETYPE: show Home › Layers & Blocks › Linetype and open its list. */
export function openLinetypeChoice(): void {
  void requestRibbonReveal({ cmd: 'LINETYPE', place: 'ribbon', tab: 'home' });
  requestLinetypePicker();
}
function subscribeOpen(fn: () => void): () => void {
  openListeners.add(fn);
  return () => openListeners.delete(fn);
}
const getOpenRequest = () => openRequest;

/**
 * One source for linetype names in the UI (stregtype-indgang-01 d): the Ribbon list, Properties and Layers all show
 * the translated name with the code, so `DASHED` from another program is still recognised.
 */
export function linetypeOptionText(tr: (text: string, ctx?: string) => string, lt: LinetypeName): string {
  const name = tr(linetypeLabel(lt), 'linetype');
  return lt === 'BYLAYER' ? name : `${name} (${lt})`;
}

/** Select value for a file's own linetype name (shown as is; choosing it changes nothing). */
export const OWN_LINETYPE_VALUE = 'file:';

/** A short drawn sample of `lt`; `layerLt` is what ByLayer draws. */
export function LinetypeSample({ lt, layerLt, width = 56 }: { lt: LinetypeName; layerLt?: LinetypeName; width?: number }) {
  const drawn = lt === 'BYLAYER' ? (layerLt ?? 'CONTINUOUS') : lt;
  const pattern = drawn === 'BYLAYER' ? [] : LINETYPE_DASHES[drawn as Exclude<LinetypeName, 'BYLAYER'>] ?? [];
  // 0.6 px per pattern unit: DASHED (12/6) reads as 7/3.6 px dashes; DOT keeps a visible dot.
  const dash = pattern.map((v) => Math.max(0.9, v * 0.6).toFixed(1)).join(' ');
  return (
    <svg className="linetype-sample" width={width} height="8" viewBox={`0 0 ${width} 8`} aria-hidden="true" focusable="false">
      <line x1="1" y1="4" x2={width - 1} y2="4" stroke="currentColor" strokeWidth="1.8" strokeDasharray={dash || undefined} />
    </svg>
  );
}

interface LinetypePickerProps {
  state: LinetypeChoiceState;
  /** Linetype of the current layer: what ByLayer draws for the next lines. */
  layerLinetype: LinetypeName;
  onChoose: (lt: LinetypeName) => void;
}

export const LinetypePicker: React.FC<LinetypePickerProps> = ({ state, layerLinetype, onChoose }) => {
  const { tr, trFmt } = useUiI18n();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const listId = useId();
  const request = useSyncExternalStore(subscribeOpen, getOpenRequest, getOpenRequest);
  const seenRequest = useRef(performance.now() - openRequestAt < OPEN_REQUEST_FRESH_MS ? -1 : request);

  const name = (lt: LinetypeName) => tr(linetypeLabel(lt), 'linetype');
  const valueName = state.value === 'VARIES' ? tr('Varies') : name(state.value);
  // The line under the button and the list heading say the same about whom the choice is for. Objects on locked
  // layers count as selected here; the result bar says how many were left as they are.
  const selectedTotal = state.count + state.locked;
  const forText = state.target === 'next'
    ? tr('For new lines')
    : selectedTotal === 1 ? tr('For 1 selected') : trFmt('For {count} selected', { count: selectedTotal });
  const heading = `${tr('Linetype')} · ${forText}`;

  const show = () => {
    const at = LINETYPE_CHOICES.indexOf(state.value === 'VARIES' ? 'BYLAYER' : state.value);
    setActive(at < 0 ? 0 : at);
    setAnchor(btnRef.current?.getBoundingClientRect() ?? null);
    setOpen(true);
  };
  const close = (focusButton: boolean) => {
    setOpen(false);
    if (focusButton) btnRef.current?.focus();
  };

  useEffect(() => {
    if (request === seenRequest.current) return;
    seenRequest.current = request;
    show();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  useEffect(() => {
    if (open) listRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (listRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onResize = () => setOpen(false);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const choose = (lt: LinetypeName) => {
    close(false);
    btnRef.current?.blur();
    onChoose(lt);
  };

  const onListKey = (e: React.KeyboardEvent) => {
    const last = LINETYPE_CHOICES.length - 1;
    let next = active;
    switch (e.key) {
      case 'ArrowDown': next = Math.min(last, active + 1); break;
      case 'ArrowUp': next = Math.max(0, active - 1); break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        e.stopPropagation();
        choose(LINETYPE_CHOICES[active]);
        return;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        close(true);
        return;
      case 'Tab':
        setOpen(false);
        return;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    setActive(next);
  };

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const triggerLabel = `${tr('Linetype')}: ${valueName}. ${forText}`;
  const shownLt: LinetypeName = state.value === 'VARIES' ? 'BYLAYER' : state.value;
  const inventory = isRibbonInventoryMode();

  return (
    <div className="layer-quick-col linetype-quick-col">
      <span className="mini-label" aria-hidden="true">{tr('Linetype')}</span>
      <button
        ref={btnRef}
        type="button"
        className="linetype-picker-btn"
        data-ribbon-cmd="LINETYPE"
        data-testid="ribbon-linetype"
        aria-haspopup="listbox"
        aria-expanded={open ? 'true' : 'false'}
        aria-controls={open ? listId : undefined}
        aria-label={inventory ? undefined : triggerLabel}
        title={`${triggerLabel} (LINETYPE)`}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            show();
          }
        }}
      >
        {inventory ? (
          <span>{tr('Linetype')}</span>
        ) : (
          <>
            <LinetypeSample lt={shownLt} layerLt={layerLinetype} width={30} />
            <span className="linetype-picker-name">{valueName}</span>
          </>
        )}
      </button>
      <span className="linetype-picker-for" data-testid="ribbon-linetype-for" aria-hidden="true">{forText}</span>
      {open && anchor && createPortal(
        <div
          ref={listRef}
          id={listId}
          className="ribbon-slideout linetype-list"
          role="listbox"
          tabIndex={-1}
          aria-label={heading}
          aria-activedescendant={`${listId}-${active}`}
          data-testid="ribbon-linetype-list"
          style={{ left: Math.max(4, Math.min(anchor.left, window.innerWidth - 248)), top: anchor.bottom + 4 }}
          onKeyDown={onListKey}
        >
          <div className="linetype-list-heading" aria-hidden="true">{heading}</div>
          {LINETYPE_CHOICES.map((lt, i) => {
            const selected = state.value === lt;
            return (
              <div
                key={lt}
                id={`${listId}-${i}`}
                data-index={i}
                data-linetype={lt}
                role="option"
                aria-selected={selected ? 'true' : 'false'}
                className={`linetype-option${i === active ? ' active' : ''}${selected ? ' selected' : ''}`}
                onPointerEnter={() => setActive(i)}
                onClick={() => choose(lt)}
              >
                <span className="linetype-check" aria-hidden="true">{selected ? '✓' : ''}</span>
                <LinetypeSample lt={lt} layerLt={layerLinetype} />
                <span className="linetype-option-name">{name(lt)}</span>
                {lt === 'BYLAYER'
                  ? <span className="linetype-option-code">{tr('usual')}</span>
                  : <span className="linetype-option-code" aria-hidden="true">{lt}</span>}
              </div>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
};
