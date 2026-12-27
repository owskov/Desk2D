import React from 'react';
import { trUi, type AppLanguage } from '@core/i18n';

export function AiPaths({ lang }: { lang: AppLanguage }) {
  return (
    <div className="prop-hint" data-testid="ai-paths">
      <div>{trUi('AI Chat answers questions about your drawing.', lang, 'aiStart')}</div>
      <div>{trUi('AI Script writes code for you to review and run.', lang, 'aiStart')}</div>
      <div>{trUi('Connect AI Agent lets another AI app work in Desk2D via MCP.', lang, 'aiStart')}</div>
    </div>
  );
}
