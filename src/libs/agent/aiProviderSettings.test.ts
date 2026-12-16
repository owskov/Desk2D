import { describe, expect, it, vi } from 'vitest';
import { aiRequestError, getDefaultAiSettings, loadAiSettings, saveAiSettings, switchAiPreset } from './aiChatClient';
import { trUi } from '@core/i18n';

describe('AI provider settings', () => {
  it('remembers custom settings across preset switches and reloads without copying credentials', () => {
    let saved = '';
    vi.stubGlobal('window', { localStorage: {
      getItem: () => saved,
      setItem: (_key: string, value: string) => { saved = value; },
    } });
    try {
      const custom = { ...switchAiPreset(getDefaultAiSettings(), 'custom'), baseUrl: 'https://example.test/v1', model: 'shop' };
      const other = switchAiPreset(custom, 'openai');
      expect(other.baseUrl).toBe('https://api.openai.com/v1');
      saveAiSettings(other);
      const restored = switchAiPreset(loadAiSettings(), 'custom');
      expect(restored.baseUrl).toBe(custom.baseUrl);
      expect(restored.model).toBe('shop');
      expect(Object.keys(restored.endpoints!.custom!).sort()).toEqual(['baseUrl', 'model']);
    } finally { vi.unstubAllGlobals(); }
  });

  it('follows the UI language by default and preserves explicit or legacy voice preferences', () => {
    let saved = '';
    vi.stubGlobal('window', { localStorage: {
      getItem: () => saved,
      setItem: (_key: string, value: string) => { saved = value; },
    } });
    try {
      saveAiSettings(loadAiSettings('en-US'));
      expect(loadAiSettings('da-DK').voiceLang).toBe('da-DK');
      saveAiSettings({ ...loadAiSettings(), voiceLang: 'en-GB', followUiLanguage: false });
      expect(loadAiSettings('da-DK').voiceLang).toBe('en-GB');
      saved = JSON.stringify({ voiceLang: 'sv-SE' });
      expect(loadAiSettings('da-DK').voiceLang).toBe('sv-SE');
    } finally { vi.unstubAllGlobals(); }
  });

  it('distinguishes hidden network failures from a known authentication rejection', () => {
    const network = aiRequestError('Failed to fetch', 'openai', false);
    expect(network).toMatch(/OpenAI.*API key.*CORS/);
    expect(network).not.toMatch(/Ollama|LM Studio|denied/);
    expect(aiRequestError('AI endpoint HTTP 401: sensitive server text', 'openai', true)).toMatch(/^Adgang afvist.*API-nøglen/);
    expect(aiRequestError('AI endpoint HTTP 403: sensitive server text', 'custom', false)).not.toContain('sensitive');
  });

  it('renders legacy English phrase keys as plain text in React', () => {
    expect(trUi('AI &amp; Voice')).toBe('AI & Voice');
    expect(trUi('Workspace &amp; Preview Features')).toBe('Workspace & Preview Features');
  });
});
