import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  hexToOklch,
  relativeLuminance,
  SCREEN_CANVAS_BACKGROUND,
  SCREEN_INK_MIN_CONTRAST,
  screenInkColor,
} from './colors';

// sort-paa-moerkt-01: black from SVG/PDF/AI/DXF/DWG was nearly invisible on the dark canvas (K4), white on the light one.

/** Hue (degrees) and chroma in OKLCh, the perceptual space the screen ink keeps the hue in. */
const hue = (hex: string): { h: number; c: number } => {
  const [, c, h] = hexToOklch(hex);
  return { h: ((h * 180) / Math.PI + 360) % 360, c };
};
const hueDistance = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/** Colours a drawing really brings in: SVG/PDF black and greys, dark brand colours, white, pale fills, the palette. */
const DARK_INK = ['#000000', '#101020', '#111122', '#1a1a1a', '#333333', '#0a1f44', '#000080', '#4b0000', '#003300', '#2b1d0e', '#7f0000', '#2f2f4f'];
const LIGHT_INK = ['#ffffff', '#f0f0f0', '#dddddd', '#ffff00', '#ffffcc', '#00ff00', '#34c759', '#facc15', '#38bdf8', '#cbd5e1', '#a7f3d0', '#fde68a'];

describe('screen ink keeps every drawing colour visible on the Model Space canvas', () => {
  it.each(['dark', 'light'] as const)('%s canvas: every colour reaches at least 3 : 1', (theme) => {
    for (const c of [...DARK_INK, ...LIGHT_INK, '#e6edf3', '#ff3b30', '#3b82f6', '#8b949e']) {
      const shown = screenInkColor(c, theme);
      expect(contrastRatio(shown, SCREEN_CANVAS_BACKGROUND[theme]), `${c} on ${theme}`).toBeGreaterThanOrEqual(SCREEN_INK_MIN_CONTRAST);
    }
  });

  it('black and very dark colours are the ones that change on the dark canvas', () => {
    for (const c of DARK_INK) {
      expect(contrastRatio(c, SCREEN_CANVAS_BACKGROUND.dark), c).toBeLessThan(3);
      expect(screenInkColor(c, 'dark'), c).not.toBe(c);
    }
    // Black becomes a light grey, like black ink on a dark CAD screen, and still darker than white.
    expect(relativeLuminance(screenInkColor('#000000', 'dark'))).toBeGreaterThan(0.5);
    expect(relativeLuminance(screenInkColor('#000000', 'dark'))).toBeLessThan(relativeLuminance('#e6edf3'));
  });

  it('white and very light colours are the ones that change on the light canvas', () => {
    for (const c of LIGHT_INK) {
      expect(contrastRatio(c, SCREEN_CANVAS_BACKGROUND.light), c).toBeLessThan(3);
      expect(screenInkColor(c, 'light'), c).not.toBe(c);
    }
    // Colour 7 keeps the paper colour it always had on the light canvas.
    expect(screenInkColor('#e6edf3', 'light')).toBe('#111827');
  });

  it('colours that are already visible stay exactly as they are', () => {
    for (const c of ['#e6edf3', '#ffffff', '#ff3b30', '#3b82f6', '#34c759', '#facc15', '#8b949e']) expect(screenInkColor(c, 'dark')).toBe(c);
    for (const c of ['#000000', '#111827', '#0a1f44', '#7f0000', '#ff3b30', '#3b82f6']) expect(screenInkColor(c, 'light')).toBe(c);
  });

  it.each(['dark', 'light'] as const)('%s canvas: the hue is kept', (theme) => {
    for (const c of theme === 'dark' ? DARK_INK : LIGHT_INK) {
      const before = hue(c);
      if (before.c < 0.04) continue;
      const after = hue(screenInkColor(c, theme));
      expect(hueDistance(before.h, after.h), `${c} → ${screenInkColor(c, theme)}`).toBeLessThanOrEqual(6);
      expect(after.c, `${c} keeps a colour`).toBeGreaterThan(0.03);
    }
  });

  it.each(['dark', 'light'] as const)('%s canvas: different colours never become one', (theme) => {
    const inputs = [...DARK_INK, ...LIGHT_INK, '#e6edf3'];
    const shown = inputs.map((c) => screenInkColor(c, theme));
    expect(new Set(shown).size).toBe(new Set(inputs).size);
    // Greys keep their order (mirrored, like colour 7): the darkest grey becomes the brightest on the dark canvas.
    const greys = ['#000000', '#1a1a1a', '#333333'].map((c) => relativeLuminance(screenInkColor(c, 'dark')));
    expect(greys[0]).toBeGreaterThan(greys[1]);
    expect(greys[1]).toBeGreaterThan(greys[2]);
  });

  it('is stable: a shown colour shown again does not move (BYBLOCK children inherit the shown colour)', () => {
    for (const theme of ['dark', 'light'] as const) {
      for (const c of [...DARK_INK, ...LIGHT_INK]) {
        const once = screenInkColor(c, theme);
        expect(screenInkColor(once, theme)).toBe(once);
      }
    }
  });

  it('leaves anything that is not a hex colour alone', () => {
    expect(screenInkColor('BYLAYER', 'dark')).toBe('BYLAYER');
    expect(screenInkColor('rgba(0,0,0,0.5)', 'dark')).toBe('rgba(0,0,0,0.5)');
    expect(screenInkColor('#000', 'dark')).toBe(screenInkColor('#000000', 'dark'));
  });
});
