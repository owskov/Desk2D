import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  joinEntities,
  makeBaseProps,
  type CadDocument,
  type LineEntity,
} from '@core/index';
import * as entityOps from '@core/entityOps';
import * as commandHints from '@core/commandHints';
import { startCommand } from './commandRunner';
import { smartDimInput, startSmartDim } from './smartDim';

function makeRectDoc(units: CadDocument['settings']['units'] = 'mm'): CadDocument {
  const doc = createBlankDocument('Part', units);
  doc.entities.push({
    ...makeBaseProps(doc),
    type: 'polyline',
    closed: true,
    vertices: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ],
  });
  return doc;
}

function addLine(doc: CadDocument, x1: number, y1: number, x2: number, y2: number): LineEntity {
  const line: LineEntity = {
    ...makeBaseProps(doc),
    type: 'line',
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  };
  doc.entities.push(line);
  return line;
}

describe('friction guidance (SMARTDIM, JOIN, unknown CLI command)', () => {
  describe('1. SMARTDIM when 0 new dimensions are added', () => {
    it('returns visible canvas outcome with alreadyDimensioned action, executed=true, and undoLabel on APPLY', () => {
      const doc = makeRectDoc('mm');
      const first = startSmartDim(doc, new Set());
      expect(first.nextState?.name).toBe('SMARTDIM');
      const applied = smartDimInput(first.nextState!, 'APPLY', doc);
      expect(applied.pushUndo).toBe(true);
      expect(applied.undoLabel).toBe('Smart Dimension');
      expect(applied.docPatch).toBeTruthy();

      const dimensionedDoc = applied.docPatch!(doc);
      const second = startSmartDim(dimensionedDoc, new Set());
      expect(second.nextState).toBeNull();
      expect(second.executed).toBe(true);
      expect(second.outcome).toBeDefined();
      expect(second.outcome?.cmd).toBe('SMARTDIM');
      expect(second.outcome?.zero).toBe(true);
      expect(second.outcome?.tone).toBe('info');
      expect(second.outcome?.summary).toBe('All dimensions for this part are already in place.');
      expect((second.outcome as { smartDimAction?: string } | undefined)?.smartDimAction).toBe('alreadyDimensioned');
    });

    it('returns switchToModel outcome when run in Paper Space', () => {
      const doc = makeRectDoc('mm');
      doc.activeSpace = doc.layouts[0]?.id ?? 'layout-1';
      const res = startSmartDim(doc, new Set());
      expect(res.nextState).toBeNull();
      expect(res.outcome).toBeDefined();
      expect(res.outcome?.cmd).toBe('SMARTDIM');
      expect(res.outcome?.zero).toBe(true);
      expect((res.outcome as { smartDimAction?: string } | undefined)?.smartDimAction).toBe('switchToModel');
    });

    it('returns pickPart outcome when Model Space has geometry without H/V reference edges', () => {
      const doc = createBlankDocument('Tilted', 'mm');
      doc.entities.push({
        ...makeBaseProps(doc),
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 0, y: 0 },
          { x: 40, y: 30 },
          { x: 10, y: 70 },
          { x: -30, y: 40 },
        ],
      });
      const res = startSmartDim(doc, new Set());
      expect(res.nextState).toBeNull();
      expect(res.outcome).toBeDefined();
      expect(res.outcome?.cmd).toBe('SMARTDIM');
      expect(res.outcome?.zero).toBe(true);
      expect((res.outcome as { smartDimAction?: string } | undefined)?.smartDimAction).toBe('pickPart');
    });
  });

  describe('2. JOIN without touching endpoints', () => {
    it('keeps joinEntities default tolerance strict (1e-3) so Laser Clean/Hatch/Boundary/Nest are unaffected', () => {
      const doc = createBlankDocument('Strict', 'mm');
      const l1 = addLine(doc, 0, 0, 50, 0);
      const l2 = addLine(doc, 50.005, 0, 100, 0);
      const strict = joinEntities([l1, l2]);
      expect(strict.joined).toHaveLength(0);
    });

    it('measures exact nearest gap, marks only the 2 gap endpoints, and suggests one-shot tolerance', () => {
      const doc = createBlankDocument('GapMm', 'mm');
      const l1 = addLine(doc, 0, 0, 50, 0);
      const l2 = addLine(doc, 50.3, 0, 100, 0);
      const res = startCommand('JOIN', doc, new Set([l1.id, l2.id]));
      expect(res.nextState).toBeNull();
      expect(res.docPatch).toBeUndefined();
      expect(res.outcome?.cmd).toBe('JOIN');
      expect(res.outcome?.zero).toBe(true);
      expect(res.outcome?.gapPoints).toHaveLength(2);
      expect(res.outcome?.gapPoints).toEqual([
        { x: 50, y: 0 },
        { x: 50.3, y: 0 },
      ]);
      const repair = (res.outcome as { joinGapRepair?: { measuredGap: number; suggestedTol: number | null; unit: string } } | undefined)
        ?.joinGapRepair;
      expect(repair).toBeDefined();
      expect(repair!.measuredGap).toBeCloseTo(0.3, 6);
      expect(repair!.suggestedTol).toBe(0.5);
      expect(repair!.unit).toBe('mm');
      expect(res.outcome?.summary).toContain('0.3 mm');
    });

    it('enforces the 5 mm physical cap across mm, cm, m and inches', () => {
      const suggest = (entityOps as unknown as {
        suggestJoinGapTolerance?: (gap: number, units: CadDocument['settings']['units']) => number | null;
      }).suggestJoinGapTolerance;
      expect(suggest).toBeTypeOf('function');

      // mm: 5 mm allowed, 5.1 mm refused
      expect(suggest!(0.3, 'mm')).toBe(0.5);
      expect(suggest!(5, 'mm')).toBe(5);
      expect(suggest!(5.1, 'mm')).toBeNull();

      // cm: 0.4 cm (4 mm) allowed, 0.6 cm (6 mm) refused
      expect(suggest!(0.03, 'cm')).toBe(0.05);
      expect(suggest!(0.4, 'cm')).toBe(0.5);
      expect(suggest!(0.6, 'cm')).toBeNull();

      // m: 0.004 m (4 mm) allowed, 0.006 m (6 mm) refused
      expect(suggest!(0.0003, 'm')).toBe(0.0005);
      expect(suggest!(0.004, 'm')).toBe(0.005);
      expect(suggest!(0.006, 'm')).toBeNull();

      // inches: 0.02 in hits 0.02 step, 0.03 in rounds up to 0.05, 0.19 in (4.826 mm) stays <= 5/25.4, 0.25 in refused
      expect(suggest!(0.02, 'in')).toBe(0.02);
      expect(suggest!(0.03, 'in')).toBe(0.05);
      const nearCap = suggest!(0.19, 'in');
      expect(nearCap).not.toBeNull();
      expect(nearCap!).toBeGreaterThanOrEqual(0.19);
      expect(nearCap! * 25.4).toBeLessThanOrEqual(5 + 1e-6);
      expect(suggest!(0.25, 'in')).toBeNull();
    });

    it('handles multiple gaps of different sizes honestly and never measures a polyline self-gap', () => {
      const measure = (entityOps as unknown as {
        measureNearestOpenGap?: (entities: readonly CadDocument['entities'][number][], baseTol?: number) => {
          minGap: number;
          points: [{ x: number; y: number }, { x: number; y: number }];
        } | null;
      }).measureNearestOpenGap;
      expect(measure).toBeTypeOf('function');

      const doc = createBlankDocument('MultiGap', 'mm');
      const l1 = addLine(doc, 0, 0, 50, 0);
      const l2 = addLine(doc, 50.3, 0, 100, 0);
      const l3 = addLine(doc, 102, 0, 150, 0);

      const firstGap = measure!([l1, l2, l3]);
      expect(firstGap?.minGap).toBeCloseTo(0.3, 6);
      expect(firstGap?.points).toEqual([{ x: 50, y: 0 }, { x: 50.3, y: 0 }]);

      const afterFirst = joinEntities([l1, l2, l3], 0.5);
      expect(afterFirst.joined).toHaveLength(1);
      expect(afterFirst.consumedIds.size).toBe(2);
      const unjoined = [l1, l2, l3].filter((e) => !afterFirst.consumedIds.has(e.id));
      expect(unjoined.map((e) => e.id)).toEqual([l3.id]);

      const nextGap = measure!([...afterFirst.joined, ...unjoined], 0.5);
      expect(nextGap?.minGap).toBeCloseTo(2, 6);
      expect(nextGap?.points).toEqual([{ x: 100, y: 0 }, { x: 102, y: 0 }]);

      // Single nearly-closed open polyline + far line must NOT report the polyline's own 0.2 mm self-gap
      const selfDoc = createBlankDocument('SelfGap', 'mm');
      const poly = {
        ...makeBaseProps(selfDoc),
        type: 'polyline' as const,
        closed: false,
        vertices: [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
          { x: 20, y: 20 },
          { x: 0, y: 0.2 },
        ],
      };
      const farLine = addLine(selfDoc, 30, 0, 50, 0);
      const interGap = measure!([poly, farLine]);
      // Polyline open ends are (0,0) and (0,0.2); nearest open-end distance to farLine (30,0) is 30, NOT 0.2 self-gap
      expect(interGap?.minGap).toBeCloseTo(30, 6);
    });
  });

  describe('3. Unknown CLI command suggestions', () => {
    it('suggests up to 3 close commands, handles transpositions, and rejects short or nonsense inputs', () => {
      const suggest = (commandHints as unknown as {
        suggestClosestCommands?: (
          rawInput: string,
          opts?: {
            showPreviewFeatures?: boolean;
            customAliases?: Record<string, string>;
            lispCommands?: Record<string, string>;
            aiEnabled?: boolean;
            max?: number;
          },
        ) => Array<{ label: string; submitToken: string }>;
      }).suggestClosestCommands;
      expect(suggest).toBeTypeOf('function');

      const linee = suggest!('LINEE', { showPreviewFeatures: false });
      expect(linee.length).toBeGreaterThanOrEqual(1);
      expect(linee.length).toBeLessThanOrEqual(3);
      expect(linee[0].label).toBe('LINE');
      expect(linee[0].submitToken).toBe('LINE');

      const cirlce = suggest!('CIRLCE', { showPreviewFeatures: false });
      expect(cirlce.map((s) => s.label)).toEqual(['CIRCLE']);

      expect(suggest!('', { showPreviewFeatures: false })).toEqual([]);
      expect(suggest!('A', { showPreviewFeatures: false })).toEqual([]);
      expect(suggest!('XX', { showPreviewFeatures: false })).toEqual([]);
      expect(suggest!('12345', { showPreviewFeatures: false })).toEqual([]);
      expect(suggest!('ZZZZZZZ', { showPreviewFeatures: false })).toEqual([]);
      expect(suggest!('ASDFGH', { showPreviewFeatures: false })).toEqual([]);
      expect(suggest!('LINE 10', { showPreviewFeatures: false })).toEqual([]);
    });

    it('never suggests Preview commands while Preview is turned off', () => {
      const suggest = (commandHints as unknown as {
        suggestClosestCommands: (
          rawInput: string,
          opts?: { showPreviewFeatures?: boolean; customAliases?: Record<string, string>; lispCommands?: Record<string, string> },
        ) => Array<{ label: string; submitToken: string }>;
      }).suggestClosestCommands;

      const offLaser = suggest('LASERCLEA', { showPreviewFeatures: false });
      // Laser Clean graduated to Core. Sketch Dimension still requires Preview.
      expect(offLaser.map((s) => s.label)).toContain('LASERCLEAN');

      const onLaser = suggest('LASERCLEA', { showPreviewFeatures: true });
      expect(onLaser.map((s) => s.label)).toContain('LASERCLEAN');

      const offSketch = suggest('SKETCHDI', { showPreviewFeatures: false });
      expect(offSketch.map((s) => s.label)).not.toContain('SKETCHDIM');
      const onSketch = suggest('SKETCHDI', { showPreviewFeatures: true });
      expect(onSketch.map((s) => s.label)).toContain('SKETCHDIM');
    });

    it('preserves and suggests custom aliases and loaded LISP commands without shadowing them', () => {
      const suggest = (commandHints as unknown as {
        suggestClosestCommands: (
          rawInput: string,
          opts?: { showPreviewFeatures?: boolean; customAliases?: Record<string, string>; lispCommands?: Record<string, string> },
        ) => Array<{ label: string; submitToken: string }>;
      }).suggestClosestCommands;

      const custom = suggest('HULLE', {
        showPreviewFeatures: false,
        customAliases: { HULLER: 'CIRCLE' },
      });
      expect(custom.map((s) => s.label)).toContain('HULLER');

      const lisp = suggest('NUMMERE', {
        showPreviewFeatures: false,
        lispCommands: { NUMMERER: 'NUMMERER' },
      });
      expect(lisp.map((s) => s.label)).toContain('NUMMERER');

      // When a custom alias overrides LINE -> CIRCLE, built-in LINE must not be falsely suggested under LINE
      const shadowedByAlias = suggest('LINEE', {
        showPreviewFeatures: false,
        customAliases: { LINE: 'CIRCLE' },
      });
      // Either LINE appears as the user's own alias (once, never duplicated) and never causes two LINE chips
      expect(shadowedByAlias.filter((s) => s.label === 'LINE')).toHaveLength(1);
    });
  });
});
