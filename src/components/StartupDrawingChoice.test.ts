import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { APP_LANGUAGES, loadAppLanguage, trUi } from '@core/i18n';
import { StartupDrawingChoice } from './StartupDrawingChoice';

const render = (next: 'sample' | 'blank', lang = APP_LANGUAGES[0].code) =>
  renderToStaticMarkup(createElement(StartupDrawingChoice, { next, lang, onChange: () => {} }));

const decode = (html: string) => html.replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');

function button(next: 'sample' | 'blank', onChange: (d: 'sample' | 'blank') => void) {
  const root = StartupDrawingChoice({ next, lang: 'en', onChange }) as ReactElement<{ children: ReactElement[] }>;
  return root.props.children.find((c) => c.type === 'button') as ReactElement<{ onClick: () => void }>;
}

describe('startup drawing choice next to the tabs', () => {
  it('explains the offer in visible text and says where to change it later', () => {
    const html = decode(render('sample', 'en'));
    expect(html).toContain('This sample drawing opens at every start.');
    expect(html).toContain('>Start blank next time</button>');
    expect(html).toContain('the next time Desk2D starts. This drawing stays open.');
    expect(html).toContain('Settings → Startup & defaults · Welcome screen');
    expect(html).toContain('aria-describedby="startup-choice-hint"');
  });

  it('confirms the blank start and offers to keep the sample instead', () => {
    const html = decode(render('blank', 'en'));
    expect(html).toContain('role="status"');
    expect(html).toContain('Next start: blank drawing.');
    expect(html).toContain('>Keep the sample</button>');
    expect(html).not.toContain('Start blank next time');
  });

  it('switches the stored choice both ways', () => {
    const onChange = vi.fn();
    button('sample', onChange).props.onClick();
    button('blank', onChange).props.onClick();
    expect(onChange.mock.calls).toEqual([['blank'], ['sample']]);
  });

  it.each(APP_LANGUAGES.filter((l) => l.code !== 'en').map((l) => l.code))('is fully translated in %s and names the real Settings section', async (lang) => {
    await loadAppLanguage(lang);
    const html = decode(render('sample', lang) + render('blank', lang));
    for (const english of ['This sample drawing opens at every start.', 'Start blank next time', 'Next start: blank drawing.',
      'Keep the sample', 'stays open', 'Settings →']) expect(html).not.toContain(english);
    expect(html).toContain(`${trUi('Settings', lang)} → ${trUi('Startup & defaults · Welcome screen', lang)}`);
  });
});
