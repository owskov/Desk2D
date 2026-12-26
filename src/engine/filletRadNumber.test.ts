import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, smartFilletTwoLines, type ArcEntity, type CadDocument, type LineEntity } from '@core/index';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from '@core/i18n';
import { commandStepCommaRole } from './commandStepComma';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

// tegn-pline-ellipse-01 (K6 in finde-ux-20261225-1235): FILLETRAD answered a typed 8 with `Invalid input "8"`, and
// after an arc was changed to 8 the next FILLET still used 10. Now a number first sets the radius of the next FILLET,
// a picked arc changes only that arc, and the line says which one changed.

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en').map((l) => loadAppLanguage(l)));
});

/** Two lines (0,0)-(100,0) and (100,0)-(100,60) filleted with R=10; FILLET's own radius is 10 as well. */
function filletedCornerDoc(): CadDocument {
  const doc = createBlankDocument('Angle', 'mm');
  const base = makeBaseProps(doc);
  const l1: LineEntity = { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
  const l2: LineEntity = { ...base, id: 'l2', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } };
  const res = smartFilletTwoLines(l1, l2, 10, { x: 20, y: 0 }, { x: 100, y: 40 }, doc)!;
  return { ...doc, entities: [res.line1, res.line2, res.arc!], settings: { ...doc.settings, filletRadius: 10 } };
}

describe('FILLETRAD', () => {
  it('a number first sets the radius of the next FILLET and changes no arc', () => {
    const doc = filletedCornerDoc();
    const s0 = startCommand('FILLETRAD', doc, new Set()).nextState!;
    expect(s0.prompt).toBe('FILLETRAD: Type a radius for the next FILLET <10>, or pick a fillet arc to change its radius:');
    const res = handleCommandInput(s0, '8', doc, null, 2);
    expect(res.nextState).toBeNull();
    const after = res.docPatch!(doc);
    expect(after.settings.filletRadius).toBe(8);
    expect(after.entities).toEqual(doc.entities);
    expect(res.logs).toEqual(['FILLETRAD: The next FILLET uses radius 8. No arc was changed.']);
    // The next FILLET offers and uses 8.
    const fillet = startCommand('FILLET', after, new Set()).nextState!;
    expect(fillet.prompt).toMatch(/R=8\b|<8>|8/);
  });

  it('a picked arc changes that arc only, and the line says so', () => {
    const doc = filletedCornerDoc();
    const s0 = startCommand('FILLETRAD', doc, new Set()).nextState!;
    const arc = doc.entities[2] as ArcEntity;
    const pt = { x: arc.center.x + arc.radius * Math.cos(-Math.PI / 4), y: arc.center.y + arc.radius * Math.sin(-Math.PI / 4) };
    const s1 = handleCommandPoint(s0, pt, doc, 2).nextState!;
    expect(s1.step).toBe(1);
    const res = handleCommandInput(s1, '8', doc, null, 2);
    const after = res.docPatch!(doc);
    expect((after.entities.find((e) => e.id === arc.id) as ArcEntity).radius).toBeCloseTo(8, 6);
    expect(after.settings.filletRadius).toBe(10);
    expect(res.logs).toEqual(['FILLETRAD: The picked arc now has radius 8 (was 10). The next FILLET still uses 10.']);
  });

  it('a word that is no radius gets an answer, and the radius step reads 8,5 as a number', () => {
    const doc = filletedCornerDoc();
    const s0 = startCommand('FILLETRAD', doc, new Set()).nextState!;
    const res = handleCommandInput(s0, 'abc', doc, null, 2);
    expect(res.logs).toEqual(['FILLETRAD: Type a radius (0 or more) for the next FILLET, or pick a fillet arc.']);
    expect(res.nextState).toBe(s0);
    expect(handleCommandInput(s0, '-2', doc, null, 2).logs).toEqual(res.logs);
    expect(commandStepCommaRole(s0)).toBe('number-only');
  });

  it.each(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en'))('%s: prompt and lines are translated', (lang) => {
    const doc = filletedCornerDoc();
    const s0 = startCommand('FILLETRAD', doc, new Set()).nextState!;
    const shown = commandPrompt(s0, lang);
    expect(shown).not.toContain('Type a radius');
    expect(shown).toContain('<10>');
    for (const line of [
      handleCommandInput(s0, '8', doc, null, 2).logs![0],
      handleCommandInput(s0, 'abc', doc, null, 2).logs![0],
    ]) {
      expect(commandHistoryLine(line, lang)).not.toBe(line);
      expect(commandHistoryLine(line, lang)).toMatch(/^FILLETRAD/);
    }
  });
});
