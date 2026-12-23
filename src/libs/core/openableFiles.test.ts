import { describe, expect, it } from 'vitest';
import { unsupportedOpenFileMessage } from './openableFiles';

describe('unsupportedOpenFileMessage', () => {
  it('explains what to export instead when a plan generator hands over an IFC file', () => {
    expect(unsupportedOpenFileMessage('House plan.IFC', 'en')).toBe(
      'Desk2D can\'t open IFC files ("House plan.IFC"). Export the drawing as DXF, DWG, PDF or SVG from the program that made it, and open that file.',
    );
    expect(unsupportedOpenFileMessage('plan.ifc', 'da')).toBe(
      'Desk2D kan ikke åbne IFC-filer ("plan.ifc"). Eksportér tegningen som DXF, DWG, PDF eller SVG fra det program, der lavede den, og åbn den fil.',
    );
  });

  it('lets every type Desk2D opens through, and files without an extension', () => {
    for (const name of ['a.dwg', 'a.DXF', 'a.pdf', 'a.ai', 'a.svg', 'a.dwt', 'a.f2dt', 'a.f2d', 'a.json', 'a.png', 'a.jpeg', 'drawing']) {
      expect(unsupportedOpenFileMessage(name, 'en')).toBeNull();
    }
  });
});
