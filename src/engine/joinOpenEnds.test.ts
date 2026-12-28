import { beforeAll, expect, it } from 'vitest';
import { createBlankDocument, loadAppLanguage, makeBaseProps, SUPPORTED_APP_LANGUAGES, trUi } from '@core/index';
import { commandOutcomeText } from '@core/commandOutcomeText';
import { startCommand } from './commandRunner';
import { joinOpenEndMarkers } from './hatchGapMarks';

beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(lang => loadAppLanguage(lang))); });

it.each([0, 12])('shows both ends of a joined outline with a %i mm opening only when open', gap => {
  const doc = createBlankDocument('Profile', 'mm');
  const corners = [[0, 0], [120, 0], [120, 30], [60, 30], [60, 80], [0, 80], [0, gap]];
  doc.entities = corners.slice(1).map(([x, y], i) => ({
    ...makeBaseProps(doc), type: 'line', p1: { x: corners[i][0], y: corners[i][1] }, p2: { x, y },
  }));
  const result = startCommand('JOIN', doc, new Set(doc.entities.map(e => e.id)));
  const joined = result.docPatch!(doc);
  expect(joined.entities).toMatchObject([{ type: 'polyline', closed: !gap }]);
  expect(result.outcome?.joinGapRepair).toBeUndefined();
  const outcome = result.outcome!;
  expect(outcome.summary).toContain(gap ? 'open polyline' : 'closed polyline');
  for (const lang of SUPPORTED_APP_LANGUAGES) {
    const markers = joinOpenEndMarkers(joined.entities, outcome.changedIds!, lang);
    const shown = commandOutcomeText('JOIN', outcome.summary, lang);
    if (lang !== 'en') expect(shown, lang).not.toBe(outcome.summary);
    expect(markers).toHaveLength(gap ? 2 : 0);
    if (!gap) continue;
    const label = trUi('Open end', lang);
    if (lang !== 'en') expect(label, lang).not.toBe('Open end');
    expect(markers).toEqual(expect.arrayContaining([
      expect.objectContaining({ point: expect.objectContaining({ x: 0, y: 0 }), label }),
      expect.objectContaining({ point: expect.objectContaining({ x: 0, y: gap }), label }),
    ]));
  }
});
