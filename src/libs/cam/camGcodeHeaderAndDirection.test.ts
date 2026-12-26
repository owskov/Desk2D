import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, createId, loadAppLanguage, makeBaseProps, SUPPORTED_APP_LANGUAGES, type AppLanguage, type CadDocument, type CadUnit } from '@core/index';
import {
  CAM_TOOL_LIBRARY,
  exportDocumentToGcode,
  simulateGcodeToolpath,
  type CamPostProcessor,
} from './camOps';
import { camCutDirectionText } from '../../components/camStudioText';

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(() => Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l))));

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

interface ParsedPathLoop {
  kind: 'Outer Profile' | 'Inner Cutout' | 'Open';
  pts: Array<{ x: number; y: number }>;
  g2Count: number;
  g3Count: number;
}

function parseFirstPassLoops(gcode: string): ParsedPathLoop[] {
  const loops: ParsedPathLoop[] = [];
  let cur: ParsedPathLoop | null = null;
  let inPass = false;
  let passDone = false;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const raw of gcode.split(/\r?\n/)) {
    const kind = /Path \d+ \(?(Outer Profile|Inner Cutout|Open)\)?/.exec(raw)?.[1] as ParsedPathLoop['kind'] | undefined;
    if (kind) {
      cur = { kind, pts: [], g2Count: 0, g3Count: 0 };
      loops.push(cur);
      inPass = false;
      passDone = false;
      continue;
    }
    if (!cur || passDone) continue;
    const line = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase();
    if (!line) continue;
    const w: Record<string, number> = {};
    for (const m of line.matchAll(/([XYZIJ])\s*(-?\d*\.?\d+)/g)) w[m[1]] = Number(m[2]);
    const nx = w.X ?? x;
    const ny = w.Y ?? y;
    const nz = w.Z ?? z;
    if (/^G0\b/.test(line) && nz > 0 && inPass) {
      passDone = true;
    } else if (/^G1\b/.test(line) && nz < 0 && w.X === undefined && w.Y === undefined) {
      inPass = true;
      cur.pts.push({ x, y });
    } else if (inPass && (/^(?:G4[012]\s+(?:D\d+\s+)?)?G[123]\b/.test(line)) && (w.X !== undefined || w.Y !== undefined)) {
      if (/^G40\b/.test(line)) {
        // Exit move off the contour: ignore for contour area
      } else if (/^G4[12]\b/.test(line)) {
        // Entry move onto the contour start point: replace plunge point with contour start
        cur.pts = [{ x: nx, y: ny }];
      } else if (/^G2\b/.test(line)) {
        cur.g2Count++;
        // Sample arc midpoint to preserve exact signed area on arcs
        const cx = x + (w.I ?? 0);
        const cy = y + (w.J ?? 0);
        const r = Math.hypot(x - cx, y - cy);
        const a0 = Math.atan2(y - cy, x - cx);
        let a1 = Math.atan2(ny - cy, nx - cx);
        let sweep = a1 - a0;
        if (sweep >= 0) sweep -= Math.PI * 2;
        for (let s = 1; s <= 8; s++) {
          const a = a0 + (sweep * s) / 8;
          cur.pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
        }
      } else if (/^G3\b/.test(line)) {
        cur.g3Count++;
        const cx = x + (w.I ?? 0);
        const cy = y + (w.J ?? 0);
        const r = Math.hypot(x - cx, y - cy);
        const a0 = Math.atan2(y - cy, x - cx);
        let a1 = Math.atan2(ny - cy, nx - cx);
        let sweep = a1 - a0;
        if (sweep <= 0) sweep += Math.PI * 2;
        for (let s = 1; s <= 8; s++) {
          const a = a0 + (sweep * s) / 8;
          cur.pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
        }
      } else {
        cur.pts.push({ x: nx, y: ny });
      }
    }
    x = nx;
    y = ny;
    z = nz;
  }
  return loops;
}

function signedArea(pts: ReadonlyArray<{ x: number; y: number }>): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

function loopExtent(pts: ReadonlyArray<{ x: number; y: number }>) {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

function makePartWithHolesDoc(units: CadUnit, drawnCw: boolean, k: number): CadDocument {
  const doc = createBlankDocument(`dir-${units}-${drawnCw ? 'cw' : 'ccw'}`);
  doc.settings.units = units;
  const rect = (x0: number, y0: number, x1: number, y1: number) => {
    const ccw = [
      { x: x0 * k, y: y0 * k },
      { x: x1 * k, y: y0 * k },
      { x: x1 * k, y: y1 * k },
      { x: x0 * k, y: y1 * k },
    ];
    return drawnCw ? [ccw[0], ...ccw.slice(1).reverse()] : ccw;
  };
  doc.entities.push(
    { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: rect(0, 0, 100, 60) },
    { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: rect(15, 20, 35, 40) },
    { ...makeBaseProps(doc), id: createId(), type: 'circle', center: { x: 70 * k, y: 30 * k }, radius: 8 * k },
  );
  return doc;
}

describe('Fixed G-code cut direction without radius compensation (A3 FACIT)', () => {
  it('cuts identical CCW-drawn and CW-drawn parts in the same climb direction (outer CW, holes CCW) in mm without changing geometry', () => {
    const docCcw = makePartWithHolesDoc('mm', false, 1);
    const docCw = makePartWithHolesDoc('mm', true, 1);
    const beforeCcw = JSON.stringify(docCcw.entities);
    const beforeCw = JSON.stringify(docCw.entities);

    for (const [label, doc] of [['drawn-CCW', docCcw], ['drawn-CW', docCw]] as const) {
      const res = exportDocumentToGcode(doc, undefined, { cutDepth: 6, stepDown: 3, units: 'mm', postProcessor: 'grbl', toolDiameter: 3 });
      expect(res.error, label).toBeUndefined();
      const loops = parseFirstPassLoops(res.gcode);
      const outer = loops.filter((l) => l.kind === 'Outer Profile');
      const inner = loops.filter((l) => l.kind === 'Inner Cutout');
      expect(outer.length, label).toBe(1);
      expect(inner.length, label).toBe(2);

      // Outer profile: CW (signedArea < 0), exact 100 x 60 mm
      expect(signedArea(outer[0].pts), `${label} outer CW`).toBeLessThan(0);
      const extO = loopExtent(outer[0].pts);
      expect(extO.w, `${label} outer W`).toBeCloseTo(100, 2);
      expect(extO.h, `${label} outer H`).toBeCloseTo(60, 2);

      // Both inner holes: CCW (signedArea > 0); circular hole uses G3 arcs, square hole 20 x 20 mm
      for (const h of inner) {
        expect(signedArea(h.pts), `${label} hole CCW`).toBeGreaterThan(0);
      }
      const circHole = inner.find((h) => h.g3Count > 0 || h.g2Count > 0);
      expect(circHole, `${label} circular hole arc`).toBeDefined();
      expect(circHole!.g3Count, `${label} inner circle uses G3 (CCW)`).toBeGreaterThan(0);
      expect(circHole!.g2Count, `${label} inner circle has no G2`).toBe(0);
      const sqHole = inner.find((h) => h !== circHole)!;
      const extSq = loopExtent(sqHole.pts);
      expect(extSq.w, `${label} square hole W`).toBeCloseTo(20, 2);
      expect(extSq.h, `${label} square hole H`).toBeCloseTo(20, 2);
    }

    // Standalone outer circle cuts CW (G2)
    const circDoc = createBlankDocument('disc');
    circDoc.entities.push({ ...makeBaseProps(circDoc), id: createId(), type: 'circle', center: { x: 50, y: 50 }, radius: 20 });
    const discRes = exportDocumentToGcode(circDoc, undefined, { cutDepth: 6, stepDown: 3, units: 'mm', postProcessor: 'grbl', toolDiameter: 3 });
    const discLoops = parseFirstPassLoops(discRes.gcode);
    expect(discLoops.length).toBe(1);
    expect(signedArea(discLoops[0].pts)).toBeLessThan(0);
    expect(discLoops[0].g2Count).toBeGreaterThan(0);
    expect(discLoops[0].g3Count).toBe(0);

    // Drawing geometry untouched
    expect(JSON.stringify(docCcw.entities)).toBe(beforeCcw);
    expect(JSON.stringify(docCw.entities)).toBe(beforeCw);
  });

  it('cuts identical CCW-drawn and CW-drawn parts in climb direction in inches (G20) with exact inch dimensions', () => {
    const k = 1 / 25.4;
    for (const drawnCw of [false, true]) {
      const doc = makePartWithHolesDoc('in', drawnCw, k);
      const res = exportDocumentToGcode(doc, undefined, { cutDepth: 0.25, stepDown: 0.125, units: 'in', postProcessor: 'grbl', toolDiameter: 0.125 });
      expect(res.error).toBeUndefined();
      expect(res.gcode).toMatch(/^G20\b/m);
      const loops = parseFirstPassLoops(res.gcode);
      const outer = loops.find((l) => l.kind === 'Outer Profile')!;
      const inner = loops.filter((l) => l.kind === 'Inner Cutout');
      expect(signedArea(outer.pts)).toBeLessThan(0);
      expect(loopExtent(outer.pts).w).toBeCloseTo(100 * k, 2);
      expect(loopExtent(outer.pts).h).toBeCloseTo(60 * k, 2);
      expect(inner.every((h) => signedArea(h.pts) > 0)).toBe(true);
    }
  });

  it('keeps G41 climb and G42 conventional on LinuxCNC and translates the direction label in all 13 languages', () => {
    const doc = makePartWithHolesDoc('mm', false, 1);
    const g41 = exportDocumentToGcode(doc, undefined, { cutDepth: 6, stepDown: 3, units: 'mm', postProcessor: 'linuxcnc', cutterComp: 'G41', toolDiameter: 3 });
    const g42 = exportDocumentToGcode(doc, undefined, { cutDepth: 6, stepDown: 3, units: 'mm', postProcessor: 'linuxcnc', cutterComp: 'G42', toolDiameter: 3 });
    expect(g41.error).toBeUndefined();
    expect(g42.error).toBeUndefined();
    const loops41 = parseFirstPassLoops(g41.gcode);
    const loops42 = parseFirstPassLoops(g42.gcode);
    expect(signedArea(loops41.find((l) => l.kind === 'Outer Profile')!.pts)).toBeLessThan(0);
    expect(signedArea(loops42.find((l) => l.kind === 'Outer Profile')!.pts)).toBeGreaterThan(0);

    const enClimb = camCutDirectionText('climb', 'en');
    const enConv = camCutDirectionText('conventional', 'en');
    expect(enClimb).toMatch(/climb/i);
    expect(enConv).toMatch(/conventional/i);
    expect(camCutDirectionText('climb', 'da')).toMatch(/medløb/i);
    expect(camCutDirectionText('conventional', 'da')).toMatch(/modløb/i);
    for (const lang of OTHER_LANGS) {
      expect(camCutDirectionText('climb', lang), lang).not.toBe(enClimb);
      expect(camCutDirectionText('conventional', lang), lang).not.toBe(enConv);
    }
  });
});
