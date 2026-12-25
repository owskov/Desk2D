import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadUnit } from '@core/index';
import {
  CAM_TOOL_LIBRARY,
  exportDocumentToGcode,
  simulateGcodeToolpath,
  type CamPostProcessor,
} from './camOps';

function makePlateDoc(units: CadUnit, w: number, h: number): CadDocument {
  const doc = createBlankDocument(`plate-${units}`);
  doc.settings.units = units;
  doc.entities.push({
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    closed: true,
    vertices: [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
    ],
  });
  return doc;
}

const POSTS: readonly CamPostProcessor[] = ['grbl', 'marlin', 'linuxcnc', 'mach3', 'fanuc'];
const PAREN_POSTS = new Set<CamPostProcessor>(['linuxcnc', 'mach3', 'fanuc']);

describe('G-code header comment with tool, diameter, depth, passes and unit (A2 FACIT)', () => {
  it('writes controller-safe tool/depth/passes/unit comment at the top for all 5 post-processors in mm', () => {
    const doc = makePlateDoc('mm', 100, 60);
    const tool = CAM_TOOL_LIBRARY.find((t) => t.id === 'em-6mm')!;

    for (const post of POSTS) {
      const res = exportDocumentToGcode(doc, undefined, {
        cutDepth: 18.3,
        stepDown: 3.0,
        units: 'mm',
        postProcessor: post,
        toolNumber: tool.toolNumber,
        toolName: tool.name,
        toolDiameter: 6,
      });
      expect(res.error, post).toBeUndefined();
      expect(res.passCount, post).toBe(7);

      const lines = res.gcode.split(/\r?\n/);
      const g21Idx = lines.findIndex((l) => /^G21\b/.test(l));
      expect(g21Idx, `${post}: G21 present`).toBeGreaterThan(0);

      // Tool comment must appear at the top of the file before G21
      const headerLines = lines.slice(0, g21Idx);
      const toolLine = headerLines.find((l) => /Tool:\s*T2\b/.test(l));
      expect(toolLine, `${post}: missing tool header comment in ${headerLines.join(' | ')}`).toBeDefined();

      // Controller comment syntax & 7-bit printable ASCII safety
      if (PAREN_POSTS.has(post)) {
        expect(toolLine!.startsWith('(') && toolLine!.endsWith(')'), `${post}: must use (...) comment`).toBe(true);
        const inner = toolLine!.slice(1, -1);
        expect(inner, `${post}: no nested parens`).not.toMatch(/[()]/);
      } else {
        expect(toolLine!.startsWith('; '), `${post}: must use ; comment`).toBe(true);
      }
      expect(/^[\x20-\x7E]+$/.test(toolLine!), `${post}: pure printable ASCII`).toBe(true);
      expect(toolLine!, `${post}: tool name`).toContain('6.0mm 2F Flat Endmill');
      expect(toolLine!, `${post}: diameter`).toContain('diameter 6 mm');
      expect(toolLine!, `${post}: depth`).toContain('depth 18.3 mm');
      expect(toolLine!, `${post}: passes`).toContain('passes 7');
      expect(toolLine!, `${post}: units`).toContain('units mm');

      // Deepest Z reaches -18.3 and simulator parses cleanly
      const zValues = lines
        .map((l) => /^G1\s+Z(-?\d+(?:\.\d+)?)/.exec(l)?.[1])
        .filter((v): v is string => Boolean(v))
        .map(Number);
      expect(Math.min(...zValues), post).toBeCloseTo(-18.3, 3);
      const sim = simulateGcodeToolpath(res.gcode);
      expect(sim.units, post).toBe('mm');
      expect(sim.segments.length, post).toBeGreaterThan(0);
    }
  });

  it('writes controller-safe tool/depth/passes/unit comment in inches (G20) without quotes or nested parens', () => {
    const doc = makePlateDoc('in', 4, 2.5);
    const tool = CAM_TOOL_LIBRARY.find((t) => t.id === 'em-1-4in')!;

    for (const post of POSTS) {
      const res = exportDocumentToGcode(doc, undefined, {
        cutDepth: 0.76,
        stepDown: 0.125,
        units: 'in',
        postProcessor: post,
        toolNumber: tool.toolNumber,
        toolName: tool.name,
        toolDiameter: 0.25,
      });
      expect(res.error, post).toBeUndefined();
      expect(res.passCount, post).toBe(7);

      const lines = res.gcode.split(/\r?\n/);
      const g20Idx = lines.findIndex((l) => /^G20\b/.test(l));
      expect(g20Idx, `${post}: G20 present`).toBeGreaterThan(0);
      const toolLine = lines.slice(0, g20Idx).find((l) => /Tool:\s*T8\b/.test(l));
      expect(toolLine, `${post}: missing inch tool header`).toBeDefined();
      expect(/^[\x20-\x7E]+$/.test(toolLine!), `${post}: pure ASCII`).toBe(true);
      expect(toolLine!, `${post}: no double quotes`).not.toContain('"');
      expect(toolLine!, `${post}: tool name sanitized`).toContain('1/4in');
      expect(toolLine!, `${post}: diameter`).toContain('diameter 0.25 in');
      expect(toolLine!, `${post}: depth`).toContain('depth 0.76 in');
      expect(toolLine!, `${post}: passes`).toContain('passes 7');
      expect(toolLine!, `${post}: units`).toContain('units in');

      const sim = simulateGcodeToolpath(res.gcode);
      expect(sim.units, post).toBe('in');
    }
  });
});
