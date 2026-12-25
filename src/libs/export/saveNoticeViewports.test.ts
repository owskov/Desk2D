import { describe, expect, it } from 'vitest';
import { copyWarning } from './saveNotice';

// toast-over-gembanner-01 (User Test S2): the DWG note about sheet viewports was only in the command history; the
// notice said "See the command history". It is now said in the notice, with the sentence of the DWG question.
const kept1 = '1 layout viewport(s) are kept for reopening in Desk2D but are not native DWG viewports yet — other CAD programs show those layouts without them.';
const kept3dropped1 = '3 layout viewport(s) are kept for reopening in Desk2D but are not native DWG viewports yet — other CAD programs show those layouts without them; 1 layout viewport(s) were too large to store and are not in the file.';
const copy = (notices: string[], fileName = 'plan.dwg') => ({ fileName, notices, pendingBlock: false });

describe('DWG save notice names sheet viewports (S2)', () => {
  it('says the viewport sentence in the notice, not only "see the command history"', () => {
    const en = copyWarning([copy([kept1])], 'en');
    expect(en).toContain('1 viewport on the sheets is kept only for Desk2D. Other CAD programs show the sheet without it.');
    expect(en).not.toContain('See the command history');
    expect(en).toContain('Also save as .f2d to retain Desk2D data.');
  });

  it('names kept and dropped viewports, in the app language', () => {
    const en = copyWarning([copy([kept3dropped1])], 'en');
    expect(en).toContain('3 viewports on the sheets are kept only for Desk2D.');
    expect(en).toContain('1 viewport on the sheets is too large for the DWG file and is left out.');
    expect(copyWarning([copy([kept1])], 'da')).toContain('1 visningsvindue på arkene gemmes kun til Desk2D.');
  });

  it('still points to the history for other changes, and names the file when several are saved', () => {
    const two = copyWarning([copy([kept1], 'a.dwg'), copy(['Custom properties omitted'], 'b.dwg')], 'en');
    expect(two).toContain('a.dwg: 1 viewport on the sheets is kept only for Desk2D.');
    expect(two).toContain('See the command history');
  });

  it('keeps the history copy as before (log)', () => {
    expect(copyWarning([copy([kept1])], 'en', { log: true })).not.toContain('viewport on the sheets');
  });
});
