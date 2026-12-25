import React, { useLayoutEffect, useRef, useState } from 'react';
import { placeFloatingCard, type FloatingCardPlacement } from '@core/floatingCardPlacement';

/**
 * What a floating card must never cover (toast-over-gembanner-01): the command line with its notices (save,
 * update, error report, import progress, files that did not open), the history drawer and tool strip that open
 * above it, autocomplete, the command outcome strip, status-bar menus, the recovery card, non-modal windows and
 * the status bar itself.
 */
export const FLOATING_CARD_OBSTACLES = [
  '.cad-cli',
  '.cad-cli > *',
  '.cad-cli .cli-tools > *',
  '.cad-cli .cli-notices > *',
  '.cli-autocomplete',
  '.command-outcome-bar',
  '.st-popover',
  '.recovery-card',
  '[role="dialog"]',
  '.cad-statusbar',
].join(', ');

/** A modal window is open: a floating card never comes on top of it. */
const MODAL_OPEN = 'dialog[open], [aria-modal="true"], [role="alertdialog"], .modal-backdrop';

/** The question and its first buttons; below this the card waits for room instead of showing a sliver. */
const MIN_USEFUL_HEIGHT = 120;

type SlotState = { place: FloatingCardPlacement | null; reason: 'shown' | 'no-room' | 'dialog' | 'measuring' };

/**
 * One shared place for every floating card. It finds the free space at the bottom right above the obstacles
 * and follows them as they come and go. Without room, or while a modal window is open, the card waits hidden
 * (kept mounted, so nothing typed into it is lost). It never moves the focus, and it never hides a card the
 * focus is in: there it keeps its last place.
 */
export const FloatingCardSlot: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<SlotState>({ place: null, reason: 'measuring' });
  const lastRef = useRef<SlotState>(state);

  useLayoutEffect(() => {
    const slot = ref.current;
    if (!slot) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const card = slot.firstElementChild as HTMLElement | null;
      if (!card) return;
      const focusInside = slot.contains(document.activeElement);
      const last = lastRef.current;
      let next: SlotState;
      if (!focusInside && document.querySelector(MODAL_OPEN)) {
        next = { place: last.place, reason: 'dialog' };
      } else {
        const obstacles: DOMRect[] = [];
        for (const el of document.querySelectorAll(FLOATING_CARD_OBSTACLES)) {
          if (slot.contains(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden') obstacles.push(r);
        }
        const workspace = document.querySelector('.cad-workspace')?.getBoundingClientRect();
        const cardHeight = card.scrollHeight;
        const place = placeFloatingCard({
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          cardWidth: card.offsetWidth,
          cardHeight,
          minHeight: Math.min(cardHeight, MIN_USEFUL_HEIGHT),
          topLimit: workspace ? Math.max(0, workspace.top) : 0,
          obstacles,
        });
        next = place ? { place, reason: 'shown' } : focusInside && last.place ? last : { place: last.place, reason: 'no-room' };
      }
      if (next.reason !== last.reason || next.place?.bottom !== last.place?.bottom || next.place?.maxHeight !== last.place?.maxHeight) {
        lastRef.current = next;
        setState(next);
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    // Notices, drawers and windows come and go through the DOM; sizes change with the window and the text.
    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'open', 'hidden', 'aria-modal', 'data-expanded', 'data-tools'],
    });
    const sizes = new ResizeObserver(schedule);
    if (slot.firstElementChild) sizes.observe(slot.firstElementChild);
    const cli = document.querySelector('.cad-cli');
    if (cli) sizes.observe(cli);
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      mutations.disconnect();
      sizes.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
    };
  }, []);

  const shown = state.reason === 'shown';
  return (
    <div
      ref={ref}
      className="floating-card-slot"
      data-testid="floating-card-slot"
      data-state={state.reason}
      aria-hidden={shown ? undefined : true}
      style={{
        bottom: state.place?.bottom ?? 8,
        ['--floating-card-max-h' as string]: state.place ? `${state.place.maxHeight}px` : undefined,
      }}
    >
      {children}
    </div>
  );
};
