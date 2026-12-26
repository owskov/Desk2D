import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { pt } from '@geom/index';
import { camSkippedScopeReasons, selectionIsMarkingOnly } from './camOps';
import { camSkippedMarkingTextText } from '../../components/camStudioText';

// cnc-tekst-udeladt (in kerf-foraeldet-skaerefil-01): TEXT / MTEXT on a marking layer selected with lines is never
// cut. CNC / CAM must say so, and how the text becomes lines, instead of leaving it out silently.
function drawing(): CadDocument {
  const d = createBlankDocument('Marks', 'mm');
  const b = makeBaseProps(d);
  d.layers.push(
    { ...d.layers[0], name: 'ENGRAVE' },
    { ...d.layers[0], name: 'MARK' },
  );
  d.entities.push(
    { ...b, layer: 'ENGRAVE', id: 'L1', type: 'line', p1: pt(0, 0), p2: pt(40, 0) },
    { ...b, layer: 'ENGRAVE', id: 'T1', type: 'text', position: pt(0, 10), text: 'A-01', height: 5, rotation: 0 } as CadEntity,
    { ...b, layer: 'MARK', id: 'M1', type: 'mtext', position: pt(0, 30), text: 'PART\\PB', height: 5, width: 40, rotation: 0, lineSpacing: 1 } as CadEntity,
    { ...b, layer: '0', id: 'P1', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(100, 0), pt(100, 50), pt(0, 50)] },
    { ...b, layer: '0', id: 'T0', type: 'text', position: pt(60, 10), text: 'plain', height: 5, rotation: 0 } as CadEntity,
  );
  return d;
}

describe('cnc-tekst-udeladt: selected marking text is reported, never cut silently', () => {
  it('TEXT and MTEXT on marking layers selected with marking lines are counted; the lines are still marking-only', () => {
    const d = drawing();
    const sel = ['L1', 'T1', 'M1'];
    expect(selectionIsMarkingOnly(d, sel)).toBe(true);
    expect(camSkippedScopeReasons(d, sel)).toEqual({ blocks: 0, markingLayers: [], markingTexts: 2 });
  });

  it('marking text selected with part outlines is counted too', () => {
    const d = drawing();
    expect(camSkippedScopeReasons(d, ['P1', 'T1']).markingTexts).toBe(1);
  });

  it('text on a normal layer, hidden marking text and the whole drawing are not counted (no new message)', () => {
    const d = drawing();
    expect(camSkippedScopeReasons(d, ['P1', 'T0']).markingTexts).toBe(0);
    expect(camSkippedScopeReasons(d, null).markingTexts).toBe(0);
    const hidden: CadDocument = { ...d, layers: d.layers.map((l) => (l.name === 'MARK' ? { ...l, visible: false } : l)) };
    expect(camSkippedScopeReasons(hidden, ['L1', 'M1']).markingTexts).toBe(0);
  });

  it('the message names the commands that turn text into lines', () => {
    expect(camSkippedMarkingTextText(1, 'en')).toMatch(/^1 text on a marking layer is not cut.*TXTEXP.*ENGRAVETEXT/);
    expect(camSkippedMarkingTextText(2, 'en')).toMatch(/^2 texts on marking layers are not cut/);
  });
});
