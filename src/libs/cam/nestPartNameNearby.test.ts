/**
 * A part keeps the name written next to it (K2, punkt 2: PIASTRA-B became "Part #3"). The name stood 6 mm above its
 * plate and 20 mm below the next part, whose own name stood just above that part, and a construction line crossed the
 * text. The name went to nobody. A text that lies between two parts goes to the closer one when the other part already
 * has its own name; when neither is named it still goes to nobody (no guessing).
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { extractNestableParts } from './nestingEngine';

function rect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = 'TAGLIO'): CadEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    layer,
    type: 'polyline',
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
}
function text(doc: CadDocument, x: number, y: number, value: string, layer = 'NOTE'): CadEntity {
  return { ...makeBaseProps(doc), id: createId(), layer, type: 'text', position: { x, y }, text: value, height: 7, rotation: 0, align: 'left' } as CadEntity;
}
function line(doc: CadDocument, x1: number, y1: number, x2: number, y2: number, layer: string): CadEntity {
  return { ...makeBaseProps(doc), id: createId(), layer, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } } as CadEntity;
}

/** The workshop drawing of the finding: plate B with its name above it, clip E above that with its own name. */
function workshop(crossingLayer: string | null, eName = true): { doc: CadDocument; names: () => string[] } {
  const doc = createBlankDocument('workshop', 'mm');
  const b = rect(doc, 220, 0, 160, 110);
  const e = rect(doc, 220, 145, 120, 85);
  doc.entities.push(b, e, text(doc, 245, 118, 'PIASTRA-B'));
  if (eName) doc.entities.push(text(doc, 230, 238, 'CLIP-E'));
  if (crossingLayer) doc.entities.push(line(doc, 300, -15, 300, 125, crossingLayer));
  const names = () => {
    const r = extractNestableParts(doc, doc.entities.map((x) => x.id), {
      groupHoles: true,
      attachMarkings: true,
      autoChainOpenContours: true,
      excludeNonCuttingLayers: true,
    });
    const byOuter = (id: string) => r.parts.find((p) => p.sourceEntityIds.includes(id));
    return [byOuter(b.id)?.partName ?? '-', byOuter(e.id)?.partName ?? '-'];
  };
  return { doc, names };
}

describe('a part keeps its name next to it', () => {
  it('PIASTRA-B stays on plate B, also when a construction line crosses the text', () => {
    for (const layer of [null, 'NOTE', 'HJÆLPELINJER', 'CONSTRUCTION', 'COSTRUZIONE']) {
      expect(workshop(layer).names(), String(layer)).toEqual(['PIASTRA-B', 'CLIP-E']);
    }
  });

  it('a text between two parts without names of their own still names neither (no guessing)', () => {
    expect(workshop('NOTE', false).names()).toEqual(['-', '-']);
  });

  it('a second text next to a part that already has a name does not move to the farther part', () => {
    const doc = createBlankDocument('two-texts', 'mm');
    const a = rect(doc, 0, 0, 160, 110, 'CUT');
    const c = rect(doc, 0, 145, 120, 85, 'CUT');
    // A's own name, and a second text 6 mm above A that is 20 mm below C: it is A's (closer), so it stays unused for C.
    doc.entities.push(a, c, text(doc, 10, -14, 'BRACKET-A'), text(doc, 25, 118, 'S235 3MM'));
    const r = extractNestableParts(doc, doc.entities.map((x) => x.id), { groupHoles: true, attachMarkings: true, autoChainOpenContours: true, excludeNonCuttingLayers: true });
    const partC = r.parts.find((p) => p.sourceEntityIds.includes(c.id));
    expect(partC?.partName).toBeUndefined();
  });
});
