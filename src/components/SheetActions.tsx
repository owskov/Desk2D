import React from 'react';
import { type AppLanguage, trUi } from '@core/i18n';

export interface SheetActionsProps {
  index: number;
  count: number;
  lang: AppLanguage;
  onCopy: () => void;
  onMove: (to: number) => void;
  menu?: boolean;
}

/** One set of actions and boundaries for the tab menu and Sheets dialog. */
export function SheetActions({ index, count, lang, onCopy, onMove, menu }: SheetActionsProps) {
  const button = { className: menu ? undefined : 'mini-btn sheet-action', role: menu ? 'menuitem' : undefined };
  return (
    <>
      <button type="button" {...button} data-testid="sheet-copy" onClick={onCopy}>{trUi('Copy sheet', lang)}</button>
      <button type="button" {...button} data-testid="sheet-left" disabled={index <= 0}
        onClick={() => onMove(index - 1)}>{trUi('Move left', lang)}</button>
      <button type="button" {...button} data-testid="sheet-right" disabled={index >= count - 1}
        onClick={() => onMove(index + 1)}>{trUi('Move right', lang)}</button>
    </>
  );
}
