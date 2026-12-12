import { describe, expect, it } from 'vitest';
import { buildAppWindowTitle } from './windowTitle';

describe('buildAppWindowTitle', () => {
  it('puts the active file first, then an unsaved marker and the Desk2D version', () => {
    expect(buildAppWindowTitle({ fileName: 'Studio_FloorPlan.dwg', dirty: false, version: '1.0.0-beta.15' })).toBe(
      'Studio_FloorPlan.dwg — Desk2D v1.0.0-beta.15',
    );
    expect(buildAppWindowTitle({ fileName: 'Plan.dxf', dirty: true, version: 'v1.0.0' })).toBe(
      'Plan.dxf * — Desk2D v1.0.0',
    );
  });

  it('shows only the product and version without a file, and strips control characters', () => {
    expect(buildAppWindowTitle({ version: '1.0.0-beta.15' })).toBe('Desk2D v1.0.0-beta.15');
    expect(buildAppWindowTitle({ fileName: '   ', version: '1.0.0' })).toBe('Desk2D v1.0.0');
    expect(buildAppWindowTitle({ fileName: 'A\nB.dwg', version: '' })).toBe('AB.dwg — Desk2D');
  });
});
