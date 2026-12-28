import React from 'react';
import type { AppLanguage } from '@core/i18n';
import { nestExportQuestionText, type NestExportInfo } from '@cam/index';

/**
 * The Export DXF question after NEST, inside a dialog that writes files itself (DWG + DXF, Send as ZIP, Publish PDF):
 * the same words, starting on Sheets only (recommended). Nothing is shown when the drawing holds no nest to ask about.
 */
export function NestExportChoice({
  info,
  uiLang,
  sheetsOnly,
  onChange,
  name,
}: {
  info: NestExportInfo;
  uiLang: AppLanguage;
  sheetsOnly: boolean;
  onChange: (sheetsOnly: boolean) => void;
  /** Radio group name and test id prefix, e.g. "package-nest" or "publish-nest". */
  name: string;
}) {
  if (!info.ask) return null;
  const text = nestExportQuestionText(info, uiLang);
  return (
    <div className="file-action-notice warning" role="group" aria-label={text.title} data-testid={`${name}-choice`} style={{ marginTop: 6, marginBottom: 0 }}>
      <div>{text.message}</div>
      <label className="check-inline">
        <input type="radio" name={name} data-testid={`${name}-sheets`} checked={sheetsOnly} onChange={() => onChange(true)} />
        {text.sheets}
      </label>
      <label className="check-inline">
        <input type="radio" name={name} data-testid={`${name}-whole`} checked={!sheetsOnly} onChange={() => onChange(false)} />
        {text.whole}
      </label>
      {sheetsOnly && <div className="prop-hint">{text.detail}</div>}
      {!sheetsOnly && text.wholeNote && <div className="prop-hint" data-testid={`${name}-whole-note`}>{text.wholeNote}</div>}
    </div>
  );
}
