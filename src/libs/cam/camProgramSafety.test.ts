import { expect, it } from 'vitest';
import { simulateGcodeToolpath } from './camOps';
import { checkProgramSheets } from './camWorkZero';

it.each(['mm', 'in'])('checks the entire download, including a non-previewed sheet in %s', unit => {
  const scale = unit === 'in' ? 1 / 25.4 : 1;
  const radius = 1.5 * scale;
  const tol = unit === 'in' ? 0.0005 : 0.01;
  const origin = { x: 900, y: 450 };
  const make = (sheet: number, x: number) => ({
    job: { sheet, origin, size: { w: 254, h: 127 } },
    sim: simulateGcodeToolpath(`${unit === 'in' ? 'G20' : 'G21'}\nG0 X500 Y500\nG0 X0 Y0\nG1 X${x} Y1 F100`),
  });
  const first = make(1, 200 * scale);
  const limit = 254 * scale + radius + tol;
  const check = (end: number, frame: typeof origin | null = origin) => {
    const second = make(2, end);
    return checkProgramSheets([first, { ...second, job: { ...second.job, origin: frame } }], scale, radius, tol);
  };
  expect(check(limit - 0.00001).ok).toBe(true);
  expect(check(limit + 0.00001).issues).toMatchObject([{ sheet: 2, reason: 'outside-sheet' }]);
  expect(check(1, null).issues).toMatchObject([{ sheet: 2, reason: 'unsafe-origin' }]);
  expect(check(1, { x: NaN, y: 0 }).ok).toBe(false);
});
