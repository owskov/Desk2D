import { describe, expect, it } from 'vitest';
import {
  ACI_STANDARD_COLORS,
  aciToHex,
  CAD_SWATCH_PALETTE,
  contrastRatio,
  hexToOklch,
  relativeLuminance,
  screenInkColor,
} from './colors';

// graatoner-laerred-01: the grey colours of a drawing (ACI 250-255, 8, 9, 7 and RGB black) and dark saturated colours
// stay visible on the canvas, can be told apart and keep their order from dark to light. Black on the dark canvas and
// white on the light canvas are shown as colour 7 (the same near-black / near-white rule DXF export writes as colour 7).

const PANES = { dark: ['#141820', '#10141c'], light: ['#f8fafc', '#f1f5f9'] } as const;
const SEVEN = { dark: '#e6edf3', light: '#111827' } as const;
/** The least contrast between two different greys: 7 against 255 in the file itself. */
const PAIR_MIN = 1.18;
/** The step between neighbouring greys on the screen ramp. */
const STEP_MIN = 1.24;

/** Dark to light in the file. */
const GREYS: Array<[string, string]> = [
  ['RGB black', '#000000'],
  ['250', ACI_STANDARD_COLORS[250]],
  ['251', ACI_STANDARD_COLORS[251]],
  ['252', ACI_STANDARD_COLORS[252]],
  ['253', ACI_STANDARD_COLORS[253]],
  ['8', ACI_STANDARD_COLORS[8]],
  ['254', ACI_STANDARD_COLORS[254]],
  ['9', ACI_STANDARD_COLORS[9]],
  ['7', ACI_STANDARD_COLORS[7]],
  ['255', ACI_STANDARD_COLORS[255]],
];

const deltaE = (a: string, b: string) => {
  const [la, ca, ha] = hexToOklch(a);
  const [lb, cb, hb] = hexToOklch(b);
  return Math.hypot(la - lb, ca * Math.cos(ha) - cb * Math.cos(hb), ca * Math.sin(ha) - cb * Math.sin(hb));
};

describe.each(['dark', 'light'] as const)('greys on the %s canvas', (theme) => {
  const shown = GREYS.map(([name, hex]) => [name, hex, screenInkColor(hex, theme)] as const);
  // The colour 7 rule: black on the dark canvas and white on the light canvas follow colour 7, out of the ramp.
  const followSeven = theme === 'dark' ? ['RGB black', '7'] : ['7', '255'];
  const ramp = shown.filter(([name]) => !followSeven.includes(name));

  it('every grey has at least 3 : 1 against both panes', () => {
    for (const [name, , ink] of shown) {
      for (const bg of PANES[theme]) expect(contrastRatio(ink, bg), `${name} ${ink} on ${bg}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('black (dark) and white (light) are shown as colour 7', () => {
    for (const [name, , ink] of shown) if (followSeven.includes(name)) expect(ink, name).toBe(SEVEN[theme]);
  });

  it('the other greys keep their order from dark to light, with a clear step between neighbours', () => {
    for (let i = 1; i < ramp.length; i++) {
      const [a, , inkA] = ramp[i - 1];
      const [b, , inkB] = ramp[i];
      expect(relativeLuminance(inkB), `${a} ${inkA} < ${b} ${inkB}`).toBeGreaterThan(relativeLuminance(inkA));
      // 254 / 9 and 7 / 255 are only 1.20 and 1.18 apart in the file; where both stay unchanged they keep that.
      const file = contrastRatio(ramp[i - 1][1], ramp[i][1]);
      expect(contrastRatio(inkA, inkB), `${a} ${inkA} / ${b} ${inkB}`).toBeGreaterThanOrEqual(Math.min(STEP_MIN, file - 0.005));
    }
  });

  it('every pair of greys that are different on the screen is at least 1.18 : 1 apart', () => {
    for (let i = 0; i < shown.length; i++) {
      for (let j = i + 1; j < shown.length; j++) {
        const [a, , inkA] = shown[i];
        const [b, , inkB] = shown[j];
        if (followSeven.includes(a) && followSeven.includes(b)) continue;
        expect(contrastRatio(inkA, inkB), `${a} ${inkA} / ${b} ${inkB}`).toBeGreaterThanOrEqual(PAIR_MIN);
      }
    }
  });

  it('greys stay grey', () => {
    for (const [name, , ink] of shown) {
      if (followSeven.includes(name) || name === '8' || name === '9') continue;
      expect(hexToOklch(ink)[1], `${name} ${ink}`).toBeLessThan(0.01);
    }
  });

  it('a grey between two ramp steps lands between them (no colour jumps back)', () => {
    let last = -1;
    for (let v = 0x30; v <= 0xd8; v += 2) {
      const hex = '#' + v.toString(16).padStart(2, '0').repeat(3);
      const y = relativeLuminance(screenInkColor(hex, theme));
      expect(y, hex).toBeGreaterThanOrEqual(last);
      last = y;
    }
  });
});

describe('dark saturated colours on the dark canvas', () => {
  const black = screenInkColor('#000000', 'dark');
  // ACI 10-249: each hue has five shades, dark to light (sub 8, 6, 4, 2, 0); the odd subs are paler tints of them.
  const columns = Array.from({ length: 24 }, (_, hue) => [8, 6, 4, 2, 0].map((sub) => aciToHex(10 + hue * 10 + sub)));
  const navy: string[][] = [['#0a1f44', '#1e3a8a'], ['#000033', '#000080', '#0000ff']];

  it.each([...columns, ...navy].map((c) => [c.join(' '), c]))('%s: visible, in order, apart from each other and from black', (_n, shades) => {
    const inks = shades.map((h) => screenInkColor(h, 'dark'));
    for (let i = 0; i < inks.length; i++) {
      for (const bg of PANES.dark) expect(contrastRatio(inks[i], bg), `${shades[i]} ${inks[i]}`).toBeGreaterThanOrEqual(3);
      expect(deltaE(inks[i], black), `${shades[i]} ${inks[i]} vs black`).toBeGreaterThan(0.05);
      if (i > 0) {
        expect(relativeLuminance(inks[i]), `${shades[i - 1]} ${inks[i - 1]} < ${shades[i]} ${inks[i]}`)
          .toBeGreaterThan(relativeLuminance(inks[i - 1]));
        expect(deltaE(inks[i], inks[i - 1]), `${shades[i - 1]} ${inks[i - 1]} / ${shades[i]} ${inks[i]}`).toBeGreaterThan(0.02);
      }
    }
  });

  it('keeps the hue', () => {
    const [, , hIn] = hexToOklch('#000080');
    const [, c, hOut] = hexToOklch(screenInkColor('#000080', 'dark'));
    expect(c).toBeGreaterThan(0.05);
    expect(Math.abs(hOut - hIn)).toBeLessThan(0.15);
  });
});

describe('ordinary colours look as before', () => {
  it('ACI 1-6, the swatch palette and every colour of at least 4.5 : 1 are unchanged on the dark canvas', () => {
    for (const aci of [1, 2, 3, 4, 5, 6, 7, 30, 50, 90, 130, 150, 210]) {
      expect(screenInkColor(ACI_STANDARD_COLORS[aci], 'dark'), `ACI ${aci}`).toBe(ACI_STANDARD_COLORS[aci]);
    }
    // Pure red (4.4 : 1) is just under the line and moves by less than the eye can see.
    expect(deltaE(screenInkColor('#ff0000', 'dark'), '#ff0000')).toBeLessThan(0.01);
    for (const s of CAD_SWATCH_PALETTE) {
      if (s.aci === 8 || s.aci === 9 || s.aci === 252) continue; // the grey swatches follow the grey ramp
      expect(screenInkColor(s.hex, 'dark'), s.name).toBe(s.hex);
    }
  });

  it('saturated colours that are visible on the light canvas are unchanged; colour 7 stays dark', () => {
    for (const hex of ['#ff3b30', '#3b82f6', '#d946ef', '#000080', '#7f0000', '#003300', '#000000', '#333333']) {
      expect(screenInkColor(hex, 'light'), hex).toBe(hex);
    }
    expect(screenInkColor('#e6edf3', 'light')).toBe('#111827');
    expect(screenInkColor('#f8fafc', 'light')).toBe('#111827');
  });

  it('near-black follows colour 7 by the DXF export rule; a tinted very dark colour keeps its hue', () => {
    expect(screenInkColor('#1c1c1c', 'dark')).toBe('#e6edf3');
    expect(screenInkColor('#101010', 'dark')).toBe('#e6edf3');
    const tinted = screenInkColor('#101020', 'dark');
    expect(tinted).not.toBe('#e6edf3');
    expect(contrastRatio(tinted, '#141820')).toBeGreaterThanOrEqual(3);
  });

  it('a colour is worked out once and then reused', () => {
    expect(screenInkColor('#505050', 'dark')).toBe(screenInkColor('#505050', 'dark'));
    expect(screenInkColor('BYLAYER', 'dark')).toBe('BYLAYER');
  });
});
