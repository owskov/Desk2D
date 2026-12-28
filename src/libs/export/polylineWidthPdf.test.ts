import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type PolylineEntity } from '@core/index';
import { exportDocumentToPdf } from './pdfExporter';

it('plots the same semicircle at sheet resolution with or without a preceding wide segment', () => {
  const doc = createBlankDocument('Arc', 'mm');
  const arc: PolylineEntity = {
    ...makeBaseProps(doc), id: 'plain', type: 'polyline', closed: false,
    vertices: [{ x: 0, y: 0, bulge: 1 }, { x: 200, y: 0 }],
  };
  doc.entities = [arc, {
    ...arc, id: 'mixed',
    vertices: [{ x: -20, y: 0, startWidth: 4, endWidth: 2 }, ...arc.vertices],
  }];
  const bytes = exportDocumentToPdf(doc, {
    ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', scale: 1, viewports: [], showTitleBlock: false,
  });
  const paths = new TextDecoder('latin1').decode(bytes).split(/\r?\n/)
    .filter(line => line.endsWith(' l S') && line.split(' l ').length > 16);
  expect(paths).toHaveLength(2);
  // At 1:1 this radius needs finer sampling than the default 32 chords.
  expect(paths[0].split(' l ').length - 1).toBeGreaterThan(32);
  expect(paths[1].split(' l ').length).toBe(paths[0].split(' l ').length);
  expect(paths[1]).toBe(paths[0]);
});
