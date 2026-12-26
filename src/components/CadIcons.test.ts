import ribbonSource from './Ribbon.tsx?raw';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { CadIcon } from './CadIcons';

const icon = (name: string, size = 15) => renderToStaticMarkup(createElement(CadIcon, { name, size }));
const inner = (svg: string) => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
const LASER = '#ea580c';
const LASER_TOOLS = ['ENGRAVETEXT', 'AILASER', 'LASERCLEAN'] as const;

describe('laser and engraving icons', () => {
  it('give each batch laser tool its own icon, unlike Text, Trim, the fallback and each other', () => {
    const others = ['TEXT', 'TRIM', 'NEST', 'SPLITPARTS', 'GEOMDOCTOR', 'KERFCOMP', 'NO_SUCH_ICON'].map((n) => inner(icon(n)));
    const own = LASER_TOOLS.map((n) => inner(icon(n)));
    for (const svg of own) for (const other of others) expect(svg).not.toBe(other);
    expect(new Set(own).size).toBe(3);
  });

  it('Engrave Name shows a name tag with the number 12 and the laser that writes it', () => {
    const svg = icon('ENGRAVETEXT');
    // Tag outline with its hole, the digits 1 and 2, and the laser nozzle, beam and spot.
    expect(svg).toContain('d="M6.5 8.5h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13L2.5 15z"');
    expect(svg).toMatch(/<path d="M8\.2 13\.4l1\.5-1\.2v6\.6M11\.6 13\.2[^"]*"/);
    expect(svg).toContain(`stroke="${LASER}"`);
    expect(svg).not.toContain('points="5,7 5,5 19,5 19,7"');
  });

  it('AI → Laser shows an artwork file being cut by the laser, not the Trim cross', () => {
    const svg = icon('AILASER', 20);
    expect(svg).toContain('d="M3 7h10l4 4v11H3z"');
    expect(svg).toContain('stroke-dasharray="1.4 1.5"');
    expect(svg).toContain(`stroke="${LASER}"`);
    expect(svg).not.toContain('stroke="#f87171"');
  });

  it('Laser Clean shows a laser-ready part in a batch whose dashed bend lines are being wiped off', () => {
    const svg = icon('LASERCLEAN');
    expect(svg).toContain(`<rect x="1.7" y="5.5" width="17.3" height="16" rx="1.5" stroke="${LASER}"`);
    expect(svg).toContain('d="M1.7 10h17.3M1.7 16.5h8" stroke="#f87171"');
    expect(svg).toMatch(/stroke="#f87171"[^>]*stroke-dasharray="3 2"/);
    expect(svg).toContain('transform="rotate(-45 13.4 16.9)"');
    expect(svg).toContain('opacity="0.55"');
  });

  it.each([15, 16, 18, 20])('keeps the 24-unit grid at %i px', (size) => {
    for (const name of LASER_TOOLS) {
      expect(icon(name, size)).toMatch(new RegExp(`^<svg[^>]* width="${size}" height="${size}" viewBox="0 0 24 24"`));
    }
  });

  it('the Ribbon uses the own icons instead of borrowing Text and Trim', () => {
    const ribbon = ribbonSource;
    const engrave = ribbon.match(/<ToolBtn cmd="ENGRAVETEXT"[^>]*>/)?.[0] ?? '';
    const ai = ribbon.match(/<ToolBtn\s+cmd="AILASER"[\s\S]*?\/>/)?.[0] ?? '';
    const clean = ribbon.match(/<ToolBtn cmd="LASERCLEAN"[^>]*>/)?.[0] ?? '';
    expect(engrave).not.toBe('');
    expect(ai).not.toBe('');
    expect(clean).not.toBe('');
    expect(engrave).not.toMatch(/icon="/);
    expect(ai).not.toMatch(/icon="/);
    expect(clean).not.toMatch(/icon="(?!LASERCLEAN")/);
  });
});
