import { describe, expect, it } from 'vitest';
import { createBlankDocument } from './index';
import { onDesk2dTitleBlock } from './paperSheet';
import { resolveSheetsSection } from '../../components/SheetsDialog';

// titelblok-oplysninger-01: a double-click on Desk2D's own title block on a sheet opens its fields (Page Setup).

describe('Desk2D title block under the mouse', () => {
  const sheet = () => createBlankDocument('Drawing1', 'mm').layouts[0];

  it('the title strip of an A3 sheet (10 mm margin, 22 mm high), nothing above it or in the margin', () => {
    const l = sheet();
    expect(onDesk2dTitleBlock(l, { x: 100, y: 20 })).toBe(true);
    expect(onDesk2dTitleBlock(l, { x: 409, y: 31.9 })).toBe(true);
    expect(onDesk2dTitleBlock(l, { x: 100, y: 33 })).toBe(false);
    expect(onDesk2dTitleBlock(l, { x: 5, y: 20 })).toBe(false);
    expect(onDesk2dTitleBlock(l, { x: 415, y: 20 })).toBe(false);
  });

  it('Full page moves it to the paper edge; switched off there is none', () => {
    const l = { ...sheet(), pageMargin: 'full' as const };
    expect(onDesk2dTitleBlock(l, { x: 2, y: 2 })).toBe(true);
    expect(onDesk2dTitleBlock(l, { x: 2, y: 23 })).toBe(false);
    expect(onDesk2dTitleBlock({ ...sheet(), showTitleBlock: false }, { x: 100, y: 20 })).toBe(false);
  });

  it('opens Page Setup (the title field is the one to type in)', () => {
    expect(resolveSheetsSection('page:title')).toBe('page');
    expect(resolveSheetsSection('page')).toBe('page');
    expect(resolveSheetsSection('publish')).toBe('publish');
    expect(resolveSheetsSection(undefined)).toBe('sheets');
  });
});
