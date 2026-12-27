import { describe, expect, it } from 'vitest';
import { pt } from '@geom/index';
import {
  arctextGlyphs,
  commitIsoLink,
  createBlankDocument,
  explodeTextToPolylines,
  makeBaseProps,
  previewIsoLink,
  type ArcTextEntity,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type CircleEntity,
  type PolylineEntity,
  type TextEntity,
} from '@core/index';
import { startCommand } from '../../engine/commandRunner';
import { buildSvgFile, serializeDrawingBlobForFormat, serializeDrawingForFormat } from './batchFileOps';
import { exportDocumentToSvg } from './svgExporter';
import { importSvgToCadDocument } from './svgImporter';
import { svgExportOptions, svgTextInDrawing, svgDocWithTextAsLines } from './svgCutFile';

/**
 * Facit (svg-folie-uden-ark-01): a sign with a contour, a hole, a TEXT and an arc text. The file for a cutter or
 * plotter has no page rectangle, no margin, true size 1:1, no dashes, and its text is either named before the export
 * or turned into strokes in the file only.
 */
const sign = (units: CadUnit = 'mm', k = 1): CadDocument => {
  const doc = createBlankDocument('Skilt', units);
  const base = makeBaseProps(doc);
  const contour: PolylineEntity = {
    ...base, id: 'kontur', type: 'polyline', closed: true,
    vertices: [pt(0, 0), pt(200 * k, 0), pt(200 * k, 80 * k), pt(0, 80 * k)],
  };
  const hole: CircleEntity = { ...base, id: 'hul', type: 'circle', center: pt(20 * k, 40 * k), radius: 10 * k, linetype: 'DASHED' };
  const label: TextEntity = {
    ...base, id: 'tekst', type: 'text', text: 'SKILT', position: pt(100 * k, 30 * k), height: 10 * k, rotation: 0, align: 'center',
  };
  const arc: ArcTextEntity = {
    ...base, id: 'bue', type: 'arctext', text: 'DESK', center: pt(160 * k, 40 * k), radius: 25 * k,
    startAngle: Math.PI / 6, endAngle: (5 * Math.PI) / 6, height: 8 * k, side: 'convex',
  };
  doc.entities = [contour, hole, label, arc] as CadEntity[];
  return doc;
};

const count = (svg: string, re: RegExp) => (svg.match(re) ?? []).length;
const root = (svg: string) => {
  const m = /<svg [^>]*viewBox="([^"]+)" width="([^"]+)" height="([^"]+)"/.exec(svg)!;
  return { viewBox: m[1].split(' ').map(Number), width: m[2], height: m[3] };
};

describe('SVG for a cutter or plotter: facit for the sign', () => {
  it('for viewing stays as today: white page and a margin', () => {
    const svg = exportDocumentToSvg(sign(), svgExportOptions('view', sign()));
    expect(count(svg, /<rect [^>]*fill="#ffffff"/g)).toBe(1);
    expect(count(svg, /<text /g)).toBe(5);
    expect(root(svg).width).toBe('220mm');
  });

  it('for a cutter: no page rectangle, no margin, true size and no dashes', () => {
    const doc = sign();
    const svg = exportDocumentToSvg(doc, svgExportOptions('cut', doc));
    expect(count(svg, /<rect /g)).toBe(0);
    expect(count(svg, /stroke-dasharray/g)).toBe(0);
    expect(count(svg, /<circle /g)).toBe(1);
    const r = root(svg);
    expect(r.width).toBe('200mm');
    expect(r.height).toBe('80mm');
    expect(r.viewBox).toEqual([0, -80, 200, 80]);
  });

  it('names the text before the export: two text objects become lines', () => {
    expect(svgTextInDrawing(sign())).toEqual({ lines: 2, kept: 0 });
  });

  it('does not convert linked illustrations or drawing notes into cuts, or count their text', () => {
    const source = sign();
    const { doc } = commitIsoLink(source, previewIsoLink(source, ['tekst'], 'iso-top').link, pt(300, 0));
    expect(doc.entities.some((e) => e.isoLinkId && e.type === 'text')).toBe(true);
    doc.layers.push({ ...doc.layers[0], name: 'CUTLIST-NOTES' });
    const label = doc.entities[2] as TextEntity;
    doc.entities.push({ ...label, id: 'note', layer: 'CUTLIST-NOTES' });
    const file = buildSvgFile(doc, { purpose: 'cut', textToLines: true }, 'en');
    expect(root(file.svg).width).toBe('200mm');
    expect(svgTextInDrawing(doc)).toEqual({ lines: 2, kept: 0 });
    expect(file.notices.join(' ')).toContain('Linked iso views');
  });

  it('makes even marking strokes solid for vinyl, keeping their layer and the usual nest pattern', () => {
    const doc = sign();
    doc.layers.push({ ...doc.layers[0], name: 'PLEGADO' });
    doc.entities[1].layer = 'PLEGADO';
    const foil = buildSvgFile(doc, { purpose: 'cut' }, 'en').svg;
    expect(foil).toContain('layer-PLEGADO');
    expect(foil).not.toContain('stroke-dasharray');
    doc.entities[0].nestCopy = { role: 'part', run: 'r', place: 0, sheet: 0 };
    expect(buildSvgFile(doc, {}, 'en').svg).toContain('stroke-dasharray');
  });

  it('text to lines changes the file only, never the drawing', () => {
    const doc = sign();
    const before = JSON.stringify(doc);
    const out = svgDocWithTextAsLines(doc);
    expect(JSON.stringify(doc)).toBe(before);
    expect(out.converted).toBe(2);
    expect(out.kept).toBe(0);
    const svg = exportDocumentToSvg(out.doc, svgExportOptions('cut', out.doc));
    expect(count(svg, /<text /g)).toBe(0);
    expect(count(svg, /<rect /g)).toBe(0);
    // S K I L T D E S K: every letter has at least one stroke.
    expect(count(svg, /<path /g)).toBeGreaterThanOrEqual(1 + 9);
    expect(root(svg).viewBox).toEqual([0, -80, 200, 80]);
  });

  it('Save As SVG for a cutter with text to lines writes the same file', () => {
    const doc = sign();
    const file = serializeDrawingForFormat(doc, 'svg', 'Skilt', 'en', { purpose: 'cut', textToLines: true });
    const svg = new TextDecoder().decode(file.bytes);
    expect(count(svg, /<text /g)).toBe(0);
    expect(count(svg, /<rect /g)).toBe(0);
    expect(root(svg).width).toBe('200mm');
  });

  it('Save As SVG for a cutter without text to lines keeps the text in the file', () => {
    const file = serializeDrawingForFormat(sign(), 'svg', 'Skilt', 'en', { purpose: 'cut' });
    const svg = new TextDecoder().decode(file.bytes);
    expect(count(svg, /<text /g)).toBe(5);
    expect(count(svg, /<rect /g)).toBe(0);
  });

  it('still honours the original cutFile override when no purpose is supplied', () => {
    const doc = sign();
    const legacy = (cutFile: boolean) => new TextDecoder().decode(serializeDrawingForFormat(doc, 'svg', undefined, 'en', { cutFile }).bytes);
    expect(legacy(true)).not.toContain('<rect ');
    expect(root(legacy(true)).width).toBe('220mm');
    doc.entities[0].nestCopy = { role: 'part', run: 'r', place: 0, sheet: 0 };
    expect(legacy(false)).toContain('<rect ');
  });

  for (const [units, k, tol] of [['mm', 1, 0.01], ['in', 1 / 25.4, 0.01 / 25.4]] as const) {
    it(`reads back in Desk2D at the same size (${units}, at most 0.01 mm off)`, async () => {
      const doc = sign(units, k);
      const before = JSON.stringify(doc);
      const options = { purpose: 'cut', textToLines: true } as const;
      const { svg } = buildSvgFile(doc, options, 'en');
      const saved = await serializeDrawingBlobForFormat(doc, 'svg', 'Sign', { svg: options });
      expect(await saved.blob.text()).toBe(svg);
      expect(JSON.stringify(doc)).toBe(before);
      expect(svg).not.toMatch(/<rect |<text |stroke-dasharray/);
      const back = importSvgToCadDocument(svg, 'back', { targetUnits: units }).doc;
      expect(back.entities).toHaveLength(17);
      const circles = back.entities.filter((e): e is CircleEntity => e.type === 'circle');
      expect(circles).toHaveLength(1);
      expect(Math.abs(circles[0].center.x - 20 * k)).toBeLessThanOrEqual(tol);
      expect(Math.abs(circles[0].center.y - 40 * k)).toBeLessThanOrEqual(tol);
      expect(Math.abs(circles[0].radius - 10 * k)).toBeLessThanOrEqual(tol);
      const pts = back.entities.flatMap((e) => (e.type === 'polyline' ? e.vertices : e.type === 'line' ? [e.p1, e.p2] : []));
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      expect(Math.abs(Math.min(...xs))).toBeLessThanOrEqual(tol);
      expect(Math.abs(Math.min(...ys))).toBeLessThanOrEqual(tol);
      expect(Math.abs(Math.max(...xs) - 200 * k)).toBeLessThanOrEqual(tol);
      expect(Math.abs(Math.max(...ys) - 80 * k)).toBeLessThanOrEqual(tol);
    });
  }
});

describe('Text to Lines (TXTEXP) on arc text', () => {
  it('turns every letter into strokes in its place and angle on the arc', () => {
    const doc = sign();
    const arc = doc.entities.find((e) => e.id === 'bue') as ArcTextEntity;
    const res = startCommand('TXTEXP', doc, new Set(['bue']));
    expect(res.docPatch).toBeDefined();
    const after = res.docPatch!(doc);
    expect(after.entities.some((e) => e.id === 'bue')).toBe(false);
    const made = after.entities.filter((e): e is PolylineEntity => e.type === 'polyline' && e.id !== 'kontur');
    // The same strokes as one centred TEXT per letter at the letter's place and angle (as the DXF file writes it).
    const expected = arctextGlyphs(arc).flatMap((g) => explodeTextToPolylines({
      ...arc, id: 'g', type: 'text', text: g.char, position: g.pos, rotation: g.rotation, align: 'center',
    } as TextEntity));
    expect(made.map((s) => s.vertices)).toEqual(expected.map((s) => s.vertices));
    // On the arc: every stroke point lies between the baseline radius and the top of the letters.
    for (const p of made.flatMap((s) => s.vertices)) {
      const r = Math.hypot(p.x - arc.center.x, p.y - arc.center.y);
      expect(r).toBeGreaterThan(arc.radius - 0.5 * arc.height);
      expect(r).toBeLessThan(arc.radius + 1.3 * arc.height);
    }
  });

  it('EXPLODE on arc text says what to do instead', () => {
    const doc = sign();
    const res = startCommand('EXPLODE', doc, new Set(['bue']));
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.join(' ')).toMatch(/Arc text.*Text to Lines \(TXTEXP\)/);
  });
});

describe('Arc text is picked on its letters', () => {
  it('a click on a letter picks it, not only a click on the arc below the letters', async () => {
    const { entityDistanceToPoint } = await import('@core/index');
    const doc = sign();
    const arc = doc.entities.find((e) => e.id === 'bue') as ArcTextEntity;
    const e = arctextGlyphs(arc).find((g) => g.char === 'E')!;
    // Half a letter outside the baseline, in the middle of the E.
    const up = { x: -Math.sin(e.rotation), y: Math.cos(e.rotation) };
    const onLetter = { x: e.pos.x + up.x * arc.height * 0.4, y: e.pos.y + up.y * arc.height * 0.4 };
    expect(entityDistanceToPoint(arc, onLetter, doc)).toBe(0);
    // Far away it stays far.
    expect(entityDistanceToPoint(arc, pt(100, 0), doc)).toBeGreaterThan(20);
  });
});
