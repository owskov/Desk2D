import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { createBlankDocument } from '@core/types';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi, type AppLanguage } from '@core/i18n';
import { aiRequestError } from '../libs/agent/aiChatClient';
import { UiLanguageProvider } from './UiLanguageContext';
import { AiAssistantPanel } from './AiAssistantPanel';
import { AgentConnectDialog } from './AgentConnectDialog';
import { ScriptAiAssist } from './ScriptAiAssist';

const noop = () => {};
const drawing = { doc: createBlankDocument(), selectedIds: new Set<string>() };
const chat = React.createElement(AiAssistantPanel, { ...drawing, activeTabId: 'a', activeTabRevision: 0,
  canUndo: false, hidden: false, mutationBlockReason: null, onApplyDocument: () => ({ applied: false }), onUndo: noop, onClose: noop });
const script = React.createElement(ScriptAiAssist, { ...drawing, lang: 'lisp', buffer: { code: '' }, openSignal: { withAi: true },
  busy: false, lastError: null, onProposal: noop, onRun: noop, onEdit: noop, onFocusEditor: noop, onDiscard: noop, onOpenHelp: noop });
const render = (panel: React.ReactNode, lang: AppLanguage) =>
  renderToStaticMarkup(React.createElement(UiLanguageProvider, { lang, children: panel }));
beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(lang => loadAppLanguage(lang))); });

it('offers a local setup and a retry without claiming an active connection', () => {
  const html = render(chat, 'da');
  expect(html).not.toContain('Aktivt slutpunkt');
  expect(html).toContain('ollama.com');
  expect(html).toContain('Prøv igen');
  expect(html).toContain('AI-indstillinger');
});

it('accepts a description before saving settings and recommends the actual default model', () => {
  const html = render(script, 'da');
  expect(html).toContain('id="script-ai-request"');
  expect(html).toContain('Vis editor');
  const model = html.match(/data-testid="script-ai-model"[^>]*value="([^"]+)"/)?.[1];
  expect(model).toBeTruthy();
  expect(html).toContain('ollama pull ' + model);
});

it.each(SUPPORTED_APP_LANGUAGES)('explains all three paths and localizes the connection guide in %s', lang => {
  const agent = React.createElement(AgentConnectDialog, { uiLang: lang, agentStatus: null, onClose: noop });
  for (const panel of [chat, script, agent]) {
    expect(render(panel, lang)).toContain('data-testid="ai-paths"');
  }
  for (const key of ['Your provider may receive messages, drawing data and selected images.',
    '{app} did not respond. Check the address in AI settings.', 'AI Chat answers questions about your drawing.',
    'AI Script writes code for you to review and run.', 'Connect AI Agent lets another AI app work in Desk2D via MCP.']) {
    const value = trUi(key, lang, 'aiStart');
    if (lang !== 'en') expect(value).not.toBe(key);
    if (key.includes('{app}')) {
      expect(aiRequestError('Failed to fetch', 'ollama', lang)).toBe(value.replace('{app}', 'Ollama'));
      expect(aiRequestError('NetworkError', 'lmstudio', lang)).toBe(value.replace('{app}', 'LM Studio'));
    } else {
      expect(render(chat, lang)).toContain(value.replaceAll("'", '&#x27;'));
    }
  }
});

it.each(SUPPORTED_APP_LANGUAGES)('uses the UI language for chat starters and the prompt in %s', lang => {
  const html = render(chat, lang);
  for (const key of ['Inspect drawing', '500x300 plate + dims', 'Audit & check', 'Explain selection',
    'Ask AI to draft, dimension, inspect, or speak with mic…']) {
    const value = trUi(key, lang, 'aiStart');
    if (lang !== 'en') expect(value).not.toBe(key);
    expect(html).toContain(value.replaceAll('&', '&amp;'));
  }
});
it('uses scalable icons for voice controls and translates the agent command chip', () => {
  const html = render(chat, 'da');
  expect(html).not.toMatch(/🔊|🔇|🎤/);
  expect(html.match(/<svg /g)?.length).toBeGreaterThanOrEqual(2);
  expect(trUi('Connect AI Agent', 'da')).toBe('Forbind AI-agent');
});
