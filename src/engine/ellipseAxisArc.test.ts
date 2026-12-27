import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine, commandPrompt, commandOptionLabel } from '@core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from '@core/i18n';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { commandStepCommaRole } from './commandStepComma';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';

// tegn-pline-ellipse-01: ELLIPSE from an axis end (E) as well as from the center, and an elliptical arc (A) with a
// start and an end angle. Before, ELLIPSE answered "A" with `Invalid input "A" for ELLIPSE.` and had no choices.

type Ellipse = Extract<CadEntity, { type: 'ellipse' }>;

function ellipse(inputs: string[], doc: CadDocument = createBlankDocument()) {
  let state: ActiveCommandState | null = startCommand('ELLIPSE', doc, new Set()).nextState!;
  const logs: string[] = [];
  const states: ActiveCommandState[] = [state];
  for (const raw of inputs) {
    const res = handleCommandInput(state!, raw, doc, null, 0);
    logs.push(...(res.logs ?? []));
    if (res.docPatch) doc = res.docPatch(doc);
    state = res.nextState;
    if (!state) break;
    states.push(state);
  }
  return { doc, state, logs, states, entity: doc.entities[doc.entities.length - 1] as Ellipse | undefined };
}

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en').map((l) => loadAppLanguage(l)));
});

describe('ELLIPSE keeps the old way', () => {
  it('a point first is still the center: scripts give the same ellipse', () => {
    const r = ellipse(['50,-10', '55,-10', '50,0']);
    expect(r.state).toBeNull();
    expect(r.entity).toMatchObject({ type: 'ellipse', center: { x: 50, y: -10 }, rx: 5, ry: 10, rotation: 0 });
    expect(r.entity!.startAngle).toBeUndefined();
    expect(r.logs).toEqual(['ELLIPSE created (rx=5.00, ry=10.00).']);
    const typed = ellipse(['0,0', '10,0', '4']);
    expect(typed.entity).toMatchObject({ center: { x: 0, y: 0 }, rx: 10, ry: 4 });
    expect(typed.logs).toEqual(['ELLIPSE created (Rx=10.00, Ry=4.00).']);
  });

  it('shows Axis end first and Arc in the first step, in English as before for the rest', () => {
    const doc = createBlankDocument();
    const s = startCommand('ELLIPSE', doc, new Set()).nextState!;
    expect(s.prompt).toBe('ELLIPSE Specify center point or [Axis end/Arc]:');
    expect(s.options.map((o) => o.keyword)).toEqual(['E', 'A']);
    expect(commandPrompt(s, 'da')).toBe('ELLIPSE Angiv centrum eller [Akse-ende (E)/Bue (A)]:');
  });

  it('explains how to enable Isocircle and keeps all three choices in isometric mode', () => {
    expect(ellipse(['I']).logs[0]).toBe('Turn on ISODRAFT, then choose Isocircle (I) in ELLIPSE.');
    const doc = createBlankDocument();
    doc.settings.isometricSnap = true;
    expect(ellipse([], doc).state!.options.map(o => o.keyword)).toEqual(['E', 'A', 'I']);
  });
});

describe('ELLIPSE Axis end', () => {
  it('two axis ends and the distance to the other axis', () => {
    const r = ellipse(['E', '0,0', '20,0', '10,5']);
    expect(r.states[1].prompt).toBe('ELLIPSE Specify axis endpoint of ellipse or [Center/Arc]:');
    expect(r.states[2].prompt).toBe('ELLIPSE Specify other endpoint of axis:');
    expect(r.states[3].prompt).toBe('ELLIPSE Specify distance to other axis:');
    expect(r.entity).toMatchObject({ type: 'ellipse', center: { x: 10, y: 0 }, rx: 10, ry: 5, rotation: 0 });
  });

  it('a typed distance works too, and a rotated axis keeps its angle', () => {
    const r = ellipse(['E', '0,0', '0,10', '2']);
    near(r.entity!.center.y, 5);
    near(r.entity!.rx, 5);
    near(r.entity!.ry, 2);
    near(r.entity!.rotation, Math.PI / 2);
  });

  it('the same point twice is refused, and C goes back to the center', () => {
    const same = ellipse(['E', '3,3', '3,3']);
    expect(same.logs).toEqual(['ELLIPSE: Major and minor axis radii must be greater than 0.']);
    expect(same.state).toMatchObject({ step: 1, mode: 'AXIS' });
    const back = ellipse(['E', 'C', '0,0', '10,0', '0,3']);
    expect(back.entity).toMatchObject({ center: { x: 0, y: 0 }, rx: 10, ry: 3 });
  });

  it('U takes back the first axis end and says so', () => {
    const r = ellipse(['E', '0,0', 'U']);
    expect(r.state).toMatchObject({ step: 0, mode: 'AXIS', points: [] });
    expect(r.logs).toContain('ELLIPSE: Axis endpoint cleared.');
    expect(commandHistoryLine('ELLIPSE: Axis endpoint cleared.', 'da')).toBe('ELLIPSE: Aksens endepunkt er ryddet.');
  });

  it('shows a live preview of the axis before the second end is set', () => {
    const r = ellipse(['E', '0,0']);
    const prev = computeCommandPreview(r.state!, { x: 20, y: 0 }, r.doc);
    expect(prev.entities[0]).toMatchObject({ type: 'ellipse', center: { x: 10, y: 0 }, rx: 10, ry: 5 });
  });
});

describe('ELLIPSE Arc', () => {
  it('center, axis, distance, then typed start and end angle', () => {
    const r = ellipse(['A', '0,0', '10,0', '0,5', '0', '90']);
    expect(r.states[1].prompt).toBe('ELLIPSE Specify center of elliptical arc or [Axis end]:');
    expect(r.states[4].prompt).toBe('ELLIPSE Specify start angle:');
    expect(r.states[5].prompt).toBe('ELLIPSE Specify end angle:');
    expect(r.entity).toMatchObject({ type: 'ellipse', center: { x: 0, y: 0 }, rx: 10, ry: 5 });
    near(r.entity!.startAngle!, 0);
    near(r.entity!.endAngle!, Math.PI / 2);
    expect(r.logs).toEqual(['ELLIPSE created (rx=10.00, ry=5.00, 0.0°–90.0°).']);
    expect(commandHistoryLine(r.logs[0], 'de')).not.toBe(r.logs[0]);
  });

  it('clicked angles are measured from the center on the ellipse', () => {
    const doc = createBlankDocument();
    let s = ellipse(['A', 'E', '-10,0', '10,0', '0,5']).state!;
    expect(s.step).toBe(3);
    s = handleCommandPoint(s, { x: 0, y: 20 }, doc, 0).nextState!;
    const prev = computeCommandPreview(s, { x: -20, y: 0 }, doc);
    expect(prev.entities[0]).toMatchObject({ type: 'ellipse' });
    near((prev.entities[0] as Ellipse).startAngle!, Math.PI / 2);
    const res = handleCommandPoint(s, { x: -20, y: 0 }, doc, 0);
    const arc = res.docPatch!(doc).entities.at(-1) as Ellipse;
    near(arc.startAngle!, Math.PI / 2);
    near(Math.abs(arc.endAngle!), Math.PI);
  });

  it('an angle off the axes becomes the ellipse parameter of that direction', () => {
    const r = ellipse(['A', '0,0', '10,0', '0,5', '45', '180']);
    // The ray at 45° meets the ellipse x²/100 + y²/25 = 1 where tan(t) = (10/5)·tan(45°).
    near(r.entity!.startAngle!, Math.atan2(10, 5));
  });

  it('the same start and end angle is refused; A twice says Arc is on', () => {
    const r = ellipse(['A', '0,0', '10,0', '0,5', '30', '30']);
    expect(r.logs).toEqual(['ELLIPSE: The end angle must differ from the start angle.']);
    expect(r.state).toMatchObject({ step: 4 });
    expect(ellipse(['A', 'A']).logs).toEqual(['ELLIPSE: Arc is already on. Click the center, or type E to start from an axis end.']);
  });

  it('numbers and points both work at the distance and angle steps', () => {
    const r = ellipse(['A', '0,0', '10,0']);
    expect(commandStepCommaRole(r.state!)).toBe('number-or-point');
    const s = ellipse(['A', '0,0', '10,0', '0,5']).state!;
    expect(commandStepCommaRole(s)).toBe('number-or-point');
    expect(commandStepCommaRole(ellipse(['E']).state!)).toBe('point');
  });

  it('DXF and DWG keep the elliptical arc', async () => {
    const r = ellipse(['A', '0,0', '10,0', '0,5', '0', '90']);
    const dxf = parseDxf(writeDxf(r.doc)).entities.find((e) => e.type === 'ellipse') as Ellipse;
    near(dxf.startAngle!, 0);
    near(dxf.endAngle!, Math.PI / 2);
    near(dxf.ry, 5);
    const dwg = (await parseDwg(writeDwgR2000(r.doc), 'arc.dwg')).doc.entities.find((e) => e.type === 'ellipse') as Ellipse;
    near(dwg.startAngle!, 0);
    near(dwg.endAngle!, Math.PI / 2);
  });
});

describe('ELLIPSE texts in all languages', () => {
  const steps = () => [
    ellipse([]).states[0],
    ellipse(['E']).state!,
    ellipse(['E', '0,0']).state!,
    ellipse(['A']).state!,
    ellipse(['A', 'E']).state!,
    ellipse(['A', '0,0', '10,0', '0,5']).state!,
    ellipse(['A', '0,0', '10,0', '0,5', '0']).state!,
  ];
  it.each(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en'))('%s: prompts, choices and messages are translated', (lang) => {
    for (const s of steps()) {
      const shown = commandPrompt(s, lang);
      expect(shown, s.prompt).not.toMatch(/Specify|Axis end|elliptical/);
      // A word that is the same as in English (French Arc) names its key by its first letter, as everywhere.
      for (const opt of s.options) {
        if (commandOptionLabel(opt.label, 'ELLIPSE', lang) !== opt.label) expect(shown).toContain(`(${opt.keyword})`);
      }
    }
    expect(commandOptionLabel('Axis end', 'ELLIPSE', lang)).not.toBe('Axis end');
    for (const line of [
      'ELLIPSE: Arc is already on. Click the center, or type E to start from an axis end.',
      'ELLIPSE: The end angle must differ from the start angle.',
      'ELLIPSE: Axis endpoint cleared.',
    ]) expect(commandHistoryLine(line, lang)).not.toBe(line);
  });
});
