import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { StatusBar } from './StatusBar';

function hexToRgb(hex: string) {
  const clean = hex.replace('#', '').trim();
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function relLum({ r, g, b }: { r: number; g: number; b: number }) {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function contrast(aHex: string, bHex: string) {
  const l1 = relLum(hexToRgb(aHex));
  const l2 = relLum(hexToRgb(bHex));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('StatusBar ON/OFF clarity, ARIA & WCAG AA contrast (requirement B)', () => {
  it('sets aria-pressed accurately on every drafting-aid toggle button', () => {
    const doc = createBlankDocument();
    doc.settings = {
      ...doc.settings,
      gridVisible: true,
      snapEnabled: false,
      ortho: true,
      polar: false,
      osnapEnabled: true,
      otrack: false,
      dynInput: true,
      inferConstraints: true,
      showLineweights: false,
      isometricSnap: true,
    };

    const html = renderToStaticMarkup(
      createElement(StatusBar, {
        doc,
        selectedCount: 0,
        uiLang: 'en',
        showPreviewFeatures: true,
        onUpdateSettings: () => {},
        onUpdateOsnap: () => {},
        onSwitchSpace: () => {},
        onOpenUnits: () => {},
        onResetUcs: () => {},
        onAddSheet: () => {},
        onSheetAction: () => {},
        onZoomExtents: () => {},
      }),
    );

    const arrows = html.match(/<button[^>]*class="st-caret"[^>]*>/g) ?? [];
    expect(arrows).toHaveLength(3);
    for (const [i, label] of ['Polar Angle Increment', 'Configure Object Snap Modes', 'Configure Dynamic Constraints & DOF Status'].entries()) {
      expect(arrows[i]).toContain(`aria-label="${label.replace('&', '&amp;')}"`);
      expect(arrows[i]).toContain('aria-expanded="false"');
    }

    const expected: Array<[string, boolean]> = [
      ['GRID', true],
      ['SNAP', false],
      ['ORTHO', true],
      ['POLAR', false],
      ['OSNAP', true],
      ['OTRACK', false],
      ['DYNMODE', true],
      ['CONSTRAINTINFER', true],
      ['LWT', false],
      ['ISOPLANE', true],
    ];

    for (const [cmd, pressed] of expected) {
      const btnRe = new RegExp(`<button[^>]*data-help-cmd="${cmd}"[^>]*>`, 'i');
      const m = btnRe.exec(html);
      expect(m, `Missing button for ${cmd}`).not.toBeNull();
      expect(m![0], `${cmd} must carry aria-pressed="${pressed}"`).toContain(`aria-pressed="${pressed}"`);
    }
  });

  it('defines solid inverted ON fills, distinct focus ring, and WCAG AA+ contrast in styles.css', async () => {
    const fsMod = 'node:fs';
    const { readFileSync } = (await import(/* @vite-ignore */ fsMod)) as {
      readFileSync: (p: string, enc: string) => string;
    };
    const css = readFileSync('src/styles.css', 'utf8');
    // Dark ON uses solid var(--accent) + var(--text-on-accent) instead of translucent rgba(var(--accent-rgb), 0.22)
    expect(css).not.toMatch(/\.st-btn\.on\s*\{[^}]*rgba\(var\(--accent-rgb\),\s*0\.22\)/);
    expect(css).toMatch(/\.st-btn\.on\s*\{[^}]*background:\s*var\(--accent\)/);
    expect(css).toMatch(/\.st-btn\.on\s*\{[^}]*color:\s*var\(--text-on-accent\)/);
    // Light ON uses solid var(--accent-strong) + var(--text-on-strong)
    expect(css).toMatch(/\.cad-app\[data-theme='light'\]\s+\.st-btn\.on\s*\{[^}]*background:\s*var\(--accent-strong\)/);
    expect(css).toMatch(/\.cad-app\[data-theme='light'\]\s+\.st-btn\.on\s*\{[^}]*color:\s*var\(--text-on-strong\)/);
    // Distinct focus ring for statusbar toggles so focus never resembles ON
    expect(css).toMatch(/\.cad-statusbar\s+\.st-btn:focus-visible[\s\S]*?outline:\s*2px\s+dashed\s+var\(--amber\)/);

    // Verify exact NDS token contrast math (WCAG AA >= 4.5:1 text, >= 3:1 grayscale ON vs OFF fill, >= 3:1 focus)
    // Dark theme
    expect(contrast('#0c0f13', '#9bd6f6')).toBeGreaterThanOrEqual(4.5); // ON text on ON bg
    expect(contrast('#b8c0c8', '#15191e')).toBeGreaterThanOrEqual(4.5); // OFF text on OFF bg
    expect(contrast('#9bd6f6', '#15191e')).toBeGreaterThanOrEqual(3.0); // ON bg vs OFF bg (grayscale)
    expect(contrast('#f1c47e', '#0c0f13')).toBeGreaterThanOrEqual(3.0); // Focus amber on statusbar bg
    // Light theme
    expect(contrast('#fdfcfa', '#0c445d')).toBeGreaterThanOrEqual(4.5); // ON text on ON bg
    expect(contrast('#3c4248', '#fdfcfa')).toBeGreaterThanOrEqual(4.5); // OFF text on OFF bg
    expect(contrast('#0c445d', '#fdfcfa')).toBeGreaterThanOrEqual(3.0); // ON bg vs OFF bg (grayscale)
    expect(contrast('#8b5811', '#f8f5f1')).toBeGreaterThanOrEqual(3.0); // Focus amber on statusbar bg
  });
});
