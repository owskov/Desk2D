import { expect, it } from 'vitest';
import { createBlankDocument, type CadEntity } from '@core/types';
import { laserQuestion } from './laserQuestion';
import { withFileTitleBlocks } from '@core/titleBlockFile';

it('ignores automatic sheets, including title blocks and viewports, but counts sheets with notes or geometry once', () => {
  const doc = createBlankDocument('Plate', 'mm');
  const ask = () => laserQuestion(doc);
  expect(ask()).toBeNull();
  doc.layouts[0].author = 'Workshop';
  const file = withFileTitleBlocks(doc);
  expect(file.layouts[0].paperEntities?.length).toBeGreaterThan(0);
  expect(laserQuestion(file)).toBeNull();
  doc.layouts[1].paperEntities = [{ type: 'text' }, { type: 'line' }] as CadEntity[];
  expect(ask()).toEqual({ sheets: 1, dimensions: 0 });
  doc.entities.push({ type: 'dimension' } as CadEntity);
  expect(ask()).toEqual({ sheets: 1, dimensions: 1 });
});

it('counts dimensions in definitions once per block, plus any in the model', () => {
  const doc = createBlankDocument('Plate', 'mm');
  doc.blocks.A = { name: 'A', basePoint: { x: 0, y: 0 }, entities: [{ type: 'dimension' } as CadEntity] };
  expect(laserQuestion(doc)).toEqual({ dimensions: 1, sheets: 0 });
  doc.entities.push({ type: 'dimension' } as CadEntity);
  expect(laserQuestion(doc)).toEqual({ dimensions: 2, sheets: 0 });
});
