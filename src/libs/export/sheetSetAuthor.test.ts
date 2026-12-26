import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument } from '@core/index';
import { createSheetSetProject, publishSheetSetToPdf } from './sheetSetOps';

// titelblok-oplysninger-01 (K7): the combined PDF of a sheet set keeps each drawing's own "Drawn by".
function part(name: string, author: string): CadDocument {
  const doc = createBlankDocument(name, 'mm');
  doc.entities.push({ ...makeBaseProps(doc), id: `${name}-c`, type: 'circle', center: { x: 0, y: 0 }, radius: 40 });
  Object.assign(doc.layouts[0], { title: name, author, drawingNumber: '', revision: '' });
  doc.layouts = [doc.layouts[0]];
  return doc;
}

const authorsIn = (pdf: Uint8Array) => new TextDecoder('latin1').decode(pdf);

describe('SHEETSET Author / studio', () => {
  const set = () => createSheetSetProject('Paket', [
    { fileName: 'konsol-01.f2d', doc: part('konsol-01', 'Anna Lind') },
    { fileName: 'flans-02.f2d', doc: part('flans-02', '') },
  ]);

  it('with the default author each drawing keeps its own, and an empty one stays empty', () => {
    const pdf = authorsIn(publishSheetSetToPdf(set()));
    expect(pdf).toContain('(Anna Lind)');
    expect(pdf).not.toContain('(Desk2D)');
  });

  it('a studio name never overwrites a drawing\'s Drawn by; it fills in only where there is none', () => {
    const project = set();
    project.author = 'Nordic Mekanik AB';
    const pdf = authorsIn(publishSheetSetToPdf(project));
    expect(pdf).toContain('(Anna Lind)');
    expect(pdf.match(/\(Nordic Mekanik AB\)/g)).toHaveLength(1);
  });
});
