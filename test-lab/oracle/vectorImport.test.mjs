import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument } from '../../src/libs/export/svgImporter';
import { importPdfToCadDocument } from '../../src/libs/export/pdfImporter';
import { checkVectorImport, orchard, webPlan } from './vectorImport.mjs';

const read = (file) => readFileSync(new URL('../corpus/public/' + file, import.meta.url));

describe('Suite 05 vector source checks', () => {
  it('distinguishes the wall hole, unstroked partition, room labels and door arc', () => {
    const { doc } = importSvgToCadDocument(read('regressions/ai-plan-web-tspan.svg').toString('utf8'));
    const check = () => checkVectorImport({ id: webPlan }, doc);
    check();
    const wall = doc.entities.find((e) => e.loops?.length === 2);
    const hole = wall.loops.pop();
    expect(check).toThrow(/hole/);
    wall.loops.push(hole);
    const arc = doc.entities.find((e) => e.layer === 'doors').vertices[1];
    arc.bulge *= -1;
    expect(check).toThrow(/quarter turn/);
    arc.bulge *= -1;
    const label = doc.entities.find((e) => e.text === '43.7 m²');
    label.position.y += 1;
    expect(check).toThrow(/43.7/);
    label.position.y -= 1;
    doc.entities[doc.entities.findIndex((e) => e.loops?.length === 1)] = wall;
    expect(check).toThrow(/partition/);
  });

  it('rejects missing and extra objects in either drawing and a misplaced PDF sheet', async () => {
    const pdf = await importPdfToCadDocument(Uint8Array.from(read('pdf/orchard-house-sample.pdf')).buffer,
      'orchard-house-sample.pdf', { scaleFactor: 1, targetUnits: 'mm' });
    const svg = importSvgToCadDocument(read('regressions/ai-plan-web-tspan.svg').toString('utf8'));
    for (const [id, { doc }] of [[orchard, pdf], [webPlan, svg]]) {
      const check = (entities) => checkVectorImport({ id }, { ...doc, entities });
      check(doc.entities);
      expect(() => check(doc.entities.slice(1))).toThrow();
      expect(() => check([...doc.entities, doc.entities[0]])).toThrow();
    }
    // The cover index also says A-201. Move the actual sheet number on the rotated fifth page.
    pdf.doc.entities.find((e) => e.text === 'A-201' && e.position.x > 4 * 462).position.x += 1;
    expect(() => checkVectorImport({ id: orchard }, pdf.doc)).toThrow(/A-201/);
  });
});
