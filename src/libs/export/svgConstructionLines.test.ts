import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type Layer } from '@core/index';
import { serializeDrawingForFormat } from './batchFileOps';
import { countConstructionLines, exportDocumentToSvg, svgConstructionLinesNotice } from './svgExporter';
import { svgConstructionLinesDrawnText, svgConstructionLinesLeftOutText } from './svgConstructionLines';

// XLINE and RAY (construction lines) in the SVG export: drawn trimmed to the frame like on screen and in the PDF,
// never growing the frame, and never in a file meant for a cutter.

const MARK = '#ff00ff';
const base = { layer: '0', linetype: 'CONTINUOUS' as const, lineweight: 0.25, ltscale: 1 };
const id = () => `e${Math.random().toString(36).slice(2)}`;

const line = (x1: number, y1: number, x2: number, y2: number, extra: Record<string, unknown> = {}): CadEntity =>
  ({ ...base, id: id(), type: 'line', color: '#00aa00', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, ...extra }) as unknown as CadEntity;
const xline = (ox: number, oy: number, dx: number, dy: number, extra: Record<string, unknown> = {}): CadEntity => {
  const l = Math.hypot(dx, dy);
  return { ...base, id: id(), type: 'xline', color: MARK, origin: { x: ox, y: oy }, dir: { x: dx / l, y: dy / l }, ...extra } as unknown as CadEntity;
};
const ray = (ox: number, oy: number, dx: number, dy: number, extra: Record<string, unknown> = {}): CadEntity =>
  ({ ...xline(ox, oy, dx, dy, extra), type: 'ray' }) as unknown as CadEntity;

/** Finite content -100..100 × -60..60 drawn as two green diagonals, plus the given objects. */
function drawing(entities: CadEntity[], opts: { frame?: boolean; at?: { x: number; y: number } } = {}): CadDocument {
  const doc = createBlankDocument('Construction', 'mm');
  const o = opts.at ?? { x: 0, y: 0 };
  doc.entities = [
    ...(opts.frame === false ? [] : [line(o.x - 100, o.y - 60, o.x + 100, o.y + 60), line(o.x - 100, o.y + 60, o.x + 100, o.y - 60)]),
    ...entities,
  ];
  return doc;
}

interface SvgLine { x1: number; y1: number; x2: number; y2: number; attrs: string }
interface Frame { minX: number; minY: number; maxX: number; maxY: number }

/** The frame in drawing coordinates (Y up), read from the root viewBox. */
function frameOf(svg: string): Frame {
  const m = /<svg [^>]*viewBox="([^"]+)"/.exec(svg);
  const [x, y, w, h] = m![1].split(/\s+/).map(Number);
  return { minX: x, maxX: x + w, minY: -(y + h), maxY: -y };
}

/** <line> elements stroked in `color`, in drawing coordinates (Y up). */
function inkLines(svg: string, color = MARK): SvgLine[] {
  const out: SvgLine[] = [];
  for (const m of svg.matchAll(/<line ([^>]*)\/>/g)) {
    const a = m[1];
    if (!a.includes(`stroke="${color}"`)) continue;
    const n = (k: string) => Number(new RegExp(`\\b${k}="([^"]+)"`).exec(a)![1]);
    out.push({ x1: n('x1'), y1: -n('y1'), x2: n('x2'), y2: -n('y2'), attrs: a });
  }
  return out;
}

const tol = (f: Frame) => Math.max(1e-6, 1e-9 * Math.max(Math.abs(f.minX), Math.abs(f.maxX), Math.abs(f.minY), Math.abs(f.maxY), f.maxX - f.minX));
const onBorder = (p: { x: number; y: number }, f: Frame) => {
  const e = tol(f);
  const inside = p.x >= f.minX - e && p.x <= f.maxX + e && p.y >= f.minY - e && p.y <= f.maxY + e;
  const edge = Math.abs(p.x - f.minX) <= e || Math.abs(p.x - f.maxX) <= e || Math.abs(p.y - f.minY) <= e || Math.abs(p.y - f.maxY) <= e;
  return inside && edge;
};
const ends = (l: SvgLine) => [{ x: l.x1, y: l.y1 }, { x: l.x2, y: l.y2 }];
/** Distance of a point from the infinite line through `o` with direction `d`. */
const offLine = (p: { x: number; y: number }, o: { x: number; y: number }, d: { x: number; y: number }) =>
  Math.abs((p.x - o.x) * d.y - (p.y - o.y) * d.x) / Math.hypot(d.x, d.y);

describe('SVG export: XLINE and RAY trimmed to the frame', () => {
  it('draws an XLINE from frame edge to frame edge and leaves the frame as it was', () => {
    const plain = exportDocumentToSvg(drawing([]));
    const svg = exportDocumentToSvg(drawing([xline(0, 0, 1, 0.3)]));
    const f = frameOf(svg);
    expect(f).toEqual(frameOf(plain));
    const ls = inkLines(svg);
    expect(ls).toHaveLength(1);
    for (const p of ends(ls[0])) {
      expect(onBorder(p, f)).toBe(true);
      expect(offLine(p, { x: 0, y: 0 }, { x: 1, y: 0.3 })).toBeLessThan(1e-6);
    }
  });

  it('draws a RAY from its start point to the frame edge, in its own direction only', () => {
    const svg = exportDocumentToSvg(drawing([ray(10, 5, -1, 0)]));
    const f = frameOf(svg);
    const [l] = inkLines(svg);
    expect(l).toBeDefined();
    const pts = ends(l).sort((a, b) => b.x - a.x);
    expect(pts[0]).toEqual({ x: 10, y: 5 });
    expect(pts[1].x).toBeCloseTo(f.minX, 6);
    expect(pts[1].y).toBeCloseTo(5, 6);
  });

  it('keeps layer, colour, lineweight and linetype like a LINE with the same properties', () => {
    const doc = drawing([]);
    const layer: Layer = { ...doc.layers[0], name: 'CONSTR', color: '#3366ff', linetype: 'DASHED', lineweight: 0.7 };
    doc.layers = [...doc.layers, layer];
    const style = { layer: 'CONSTR', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1 };
    doc.entities.push(xline(0, 0, 1, 1, style), line(-10, -10, 10, 10, style));
    const svg = exportDocumentToSvg(doc);
    const ls = inkLines(svg, '#3366ff');
    expect(ls).toHaveLength(2);
    const attrsOf = (l: SvgLine) => l.attrs.replace(/\b[xy][12]="[^"]*"\s*/g, '');
    expect(attrsOf(ls[0])).toBe(attrsOf(ls[1]));
    expect(ls[0].attrs).toContain('stroke-dasharray');
    // Inside the layer's own group
    const group = /<g id="layer-CONSTR">([\s\S]*?)<\/g>/.exec(svg)![1];
    expect(inkLines(group, '#3366ff')).toHaveLength(2);
  });

  it.each([
    ['horizontal', 1, 0],
    ['vertical', 0, 1],
    ['diagonal', 1, 1],
    ['anti-diagonal', -1, 1],
    ['steep', 0.05, -1],
    ['shallow', -1, -0.02],
  ])('XLINE and RAY in every direction (%s)', (_name, dx, dy) => {
    const svg = exportDocumentToSvg(drawing([xline(3, -2, dx, dy), ray(3, -2, dx, dy, { color: '#0055aa' })]));
    const f = frameOf(svg);
    const [x] = inkLines(svg);
    for (const p of ends(x)) {
      expect(onBorder(p, f)).toBe(true);
      expect(offLine(p, { x: 3, y: -2 }, { x: dx, y: dy })).toBeLessThan(1e-6);
    }
    const [r] = inkLines(svg, '#0055aa');
    const [a, b] = ends(r);
    const start = a.x === 3 && a.y === -2 ? a : b;
    const end = start === a ? b : a;
    expect(start).toEqual({ x: 3, y: -2 });
    expect(onBorder(end, f)).toBe(true);
    // The far end lies ahead of the start point, never behind it
    expect((end.x - 3) * dx + (end.y + 2) * dy).toBeGreaterThan(0);
  });

  it('leaves out lines that miss the frame, and a RAY pointing away from it, without growing the frame', () => {
    const plain = frameOf(exportDocumentToSvg(drawing([])));
    const svg = exportDocumentToSvg(drawing([xline(0, 5000, 1, 0), ray(5000, 0, 1, 0), xline(-5000, -5000, 1, -1)]));
    expect(frameOf(svg)).toEqual(plain);
    expect(inkLines(svg)).toHaveLength(0);
  });

  it('draws a RAY that starts outside the frame and runs into it', () => {
    const svg = exportDocumentToSvg(drawing([ray(-5000, 7, 1, 0)]));
    const f = frameOf(svg);
    const [l] = inkLines(svg);
    for (const p of ends(l)) {
      expect(onBorder(p, f)).toBe(true);
      expect(p.y).toBeCloseTo(7, 6);
    }
  });

  it('a line that only touches a frame corner gives no zero-length stroke; one along an edge is drawn on it', () => {
    const f = frameOf(exportDocumentToSvg(drawing([])));
    const corner = xline(f.maxX, f.maxY, 1, -1);
    const edge = xline(0, f.maxY, 1, 0, { color: '#0055aa' });
    const svg = exportDocumentToSvg(drawing([corner, edge]));
    expect(frameOf(svg)).toEqual(f);
    for (const l of inkLines(svg)) expect(Math.hypot(l.x2 - l.x1, l.y2 - l.y1)).toBeGreaterThan(1e-6);
    const [e] = inkLines(svg, '#0055aa');
    expect(e).toBeDefined();
    expect(Math.abs(e.x2 - e.x1)).toBeCloseTo(f.maxX - f.minX, 6);
  });

  it('a frame of only construction lines: a usable file around them, never an empty sheet', () => {
    const svg = exportDocumentToSvg(drawing([xline(250, 40, 1, 0), ray(250, 40, 0, 1, { color: '#0055aa' })], { frame: false }));
    const f = frameOf(svg);
    expect(f.minX).toBeLessThan(250);
    expect(f.maxX).toBeGreaterThan(250);
    expect(f.minY).toBeLessThan(40);
    expect(f.maxY).toBeGreaterThan(40);
    expect(inkLines(svg)).toHaveLength(1);
    expect(inkLines(svg, '#0055aa')).toHaveLength(1);
  });

  it('works at large coordinates (6 million)', () => {
    const at = { x: 6_000_000, y: 6_000_123 };
    const svg = exportDocumentToSvg(drawing([xline(at.x + 1.5, at.y - 2.25, 1, 0.5)], { at }));
    const f = frameOf(svg);
    expect(f.minX).toBeGreaterThan(at.x - 200);
    expect(f.maxX).toBeLessThan(at.x + 200);
    const [l] = inkLines(svg);
    for (const p of ends(l)) {
      expect(onBorder(p, f)).toBe(true);
      expect(offLine(p, { x: at.x + 1.5, y: at.y - 2.25 }, { x: 1, y: 0.5 })).toBeLessThan(1e-4);
    }
  });

  it('honours a viewport frame (cropped preview)', () => {
    const vp = { minX: -20, minY: -10, maxX: 20, maxY: 10 };
    const svg = exportDocumentToSvg(drawing([xline(0, 0, 1, 1)]), { viewportBBox: vp });
    const [l] = inkLines(svg);
    for (const p of ends(l)) expect(onBorder(p, vp)).toBe(true);
  });
});

describe('SVG export: construction lines inside blocks and XREFs', () => {
  function withBlock(insert: Record<string, unknown>, blockEnts: CadEntity[]): CadDocument {
    const doc = drawing([]);
    doc.blocks = { B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: blockEnts } } as unknown as CadDocument['blocks'];
    doc.entities.push({ ...base, id: id(), type: 'insert', color: '#00aa00', blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, ...insert } as unknown as CadEntity);
    return doc;
  }
  const plain = () => frameOf(exportDocumentToSvg(drawing([])));

  it.each([
    ['moved', { position: { x: 10, y: 20 } }, { x: 10, y: 20 }, { x: 1, y: 1 }],
    ['scaled', { position: { x: 10, y: 0 }, scaleX: 3, scaleY: 0.5 }, { x: 10, y: 0 }, { x: 3, y: 0.5 }],
    ['rotated', { rotation: Math.PI / 2 }, { x: 0, y: 0 }, { x: -1, y: 1 }],
    ['mirrored', { scaleX: -1 }, { x: 0, y: 0 }, { x: -1, y: 1 }],
  ])('a %s block: the XLINE follows the block and is trimmed to the frame', (_n, ins, o, d) => {
    // The block's XLINE: through (0,0) direction (1,1) normalised; its origin far away must not grow the frame.
    const doc = withBlock(ins, [xline(0, 0, 1, 1, { color: 'BYBLOCK' })]);
    doc.entities[doc.entities.length - 1] = { ...doc.entities[doc.entities.length - 1], color: MARK } as CadEntity;
    const svg = exportDocumentToSvg(doc);
    const f = frameOf(svg);
    expect(f).toEqual(plain());
    const [l] = inkLines(svg);
    expect(l).toBeDefined();
    // Expected world line: through o, direction d = the block transform applied to (1,1)
    for (const p of ends(l)) {
      expect(onBorder(p, f)).toBe(true);
      expect(offLine(p, o, d)).toBeLessThan(1e-4); // coordinates are written with 4 decimals
    }
  });

  it('a block XLINE whose origin lies far outside the drawing does not grow the frame', () => {
    const doc = withBlock({}, [xline(90_000, 0, 0, 1, { color: MARK }), xline(0, 0, 1, 0, { color: MARK })]);
    const svg = exportDocumentToSvg(doc);
    expect(frameOf(svg)).toEqual(plain());
    // the vertical one at x = 90000 is outside the frame, the horizontal one crosses it
    expect(inkLines(svg)).toHaveLength(1);
  });

  it('a clipped block keeps its clip: the XLINE is drawn inside the clip group', () => {
    const clipPolygon = [{ x: -20, y: -20 }, { x: 20, y: -20 }, { x: 20, y: 20 }, { x: -20, y: 20 }];
    const doc = withBlock({ clipPolygon }, [xline(0, 0, 1, 0, { color: MARK })]);
    const svg = exportDocumentToSvg(doc);
    const ls = inkLines(svg);
    expect(ls.length).toBeGreaterThan(0);
    for (const l of ls) for (const p of ends(l)) expect(Math.abs(p.x)).toBeLessThanOrEqual(Math.max(20, frameOf(svg).maxX) + 1e-6);
    // Either cut to the clip, or drawn under a clip-path
    const cut = ls.every((l) => Math.abs(l.x1) <= 20 + 1e-6 && Math.abs(l.x2) <= 20 + 1e-6);
    expect(cut || /<g clip-path="url\(#clip-\d+\)">[^]*stroke="#ff00ff"/.test(svg)).toBe(true);
  });

  it('a loaded XREF draws its construction lines trimmed to the frame', () => {
    const doc = drawing([]);
    doc.entities.push({
      ...base, id: id(), type: 'xref', color: MARK, name: 'X', fileName: 'x.dxf', position: { x: 5, y: 5 }, scaleX: 1, scaleY: 1, rotation: 0,
      opacity: 1, loaded: true, entities: [xline(0, 0, 1, 0, { color: MARK }), ray(0, 0, 0, -1, { color: '#0055aa' })],
    } as unknown as CadEntity);
    const svg = exportDocumentToSvg(doc);
    const f = frameOf(svg);
    const [x] = inkLines(svg);
    for (const p of ends(x)) {
      expect(onBorder(p, f)).toBe(true);
      expect(p.y).toBeCloseTo(5, 6);
    }
    const [r] = inkLines(svg, '#0055aa');
    expect(ends(r).some((p) => p.x === 5 && p.y === 5)).toBe(true);
    expect(Math.min(r.y1, r.y2)).toBeCloseTo(f.minY, 6);
  });
});

describe('SVG export: hidden objects and layers', () => {
  it('follows the same layer rules as a LINE: hidden, frozen and hidden objects out; Plot-off layers in (as lines)', () => {
    const doc = drawing([]);
    const L = (name: string, p: Partial<Layer>): Layer => ({ ...doc.layers[0], name, color: MARK, ...p });
    doc.layers = [...doc.layers, L('OFF', { visible: false }), L('FROZEN', { frozen: true }), L('NOPLOT', { printable: false })];
    const both = (layer: string) => [xline(0, 1, 1, 0, { layer, color: 'BYLAYER' }), line(-5, 1, 5, 1, { layer, color: 'BYLAYER' })];
    doc.entities.push(...both('OFF'), ...both('FROZEN'), xline(0, 2, 1, 0, { visible: false }));
    const hidden = exportDocumentToSvg(doc);
    expect(inkLines(hidden)).toHaveLength(0);
    doc.entities.push(...both('NOPLOT'));
    const svg = exportDocumentToSvg(doc);
    expect(inkLines(svg)).toHaveLength(2);
  });

  it('hidden objects inside a block are left out', () => {
    const doc = drawing([]);
    doc.blocks = { B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [xline(0, 0, 1, 0, { color: MARK, visible: false })] } } as unknown as CadDocument['blocks'];
    doc.entities.push({ ...base, id: id(), type: 'insert', color: '#00aa00', blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as unknown as CadEntity);
    expect(inkLines(exportDocumentToSvg(doc))).toHaveLength(0);
  });
});

describe('SVG as a cutting file: construction lines never become cuts', () => {
  it('constructionLines: false leaves them out, also inside blocks, and countConstructionLines says how many', () => {
    const doc = drawing([xline(0, 0, 1, 0), ray(0, 0, 0, 1)]);
    doc.blocks = { B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [xline(0, 0, 1, 1, { color: MARK })] } } as unknown as CadDocument['blocks'];
    doc.entities.push({ ...base, id: id(), type: 'insert', color: '#00aa00', blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as unknown as CadEntity);
    expect(countConstructionLines(doc)).toBe(3);
    expect(inkLines(exportDocumentToSvg(doc)).length).toBeGreaterThan(0);
    const cut = exportDocumentToSvg(doc, { constructionLines: false });
    expect(inkLines(cut)).toHaveLength(0);
    expect(frameOf(cut)).toEqual(frameOf(exportDocumentToSvg(drawing([]))));
  });

  it('Batch SVG of a nested drawing (a cutting file) leaves them out and says so', () => {
    const doc = drawing([xline(0, 0, 1, 0)]);
    doc.entities = doc.entities.map((e, i) => (i < 2 ? ({ ...e, nestCopy: { role: 'part', run: 'r1', place: i, sheet: 0 } } as CadEntity) : e));
    const res = serializeDrawingForFormat(doc, 'svg', 'Construction', 'en');
    const svg = new TextDecoder().decode(res.bytes);
    expect(inkLines(svg)).toHaveLength(0);
    expect(res.notices.join(' ')).toMatch(/construction line/i);
  });

  it('Batch SVG of an ordinary drawing draws them and says they are trimmed to the frame', () => {
    const res = serializeDrawingForFormat(drawing([xline(0, 0, 1, 0)]), 'svg', 'Construction', 'en');
    expect(inkLines(new TextDecoder().decode(res.bytes))).toHaveLength(1);
    expect(res.notices.join(' ')).toMatch(/construction line/i);
  });
});

describe('SVG construction-line notices', () => {
  it('count one and several, in the UI language', () => {
    expect(svgConstructionLinesDrawnText(1, 'en')).toBe('1 construction line (XLINE/RAY) is drawn trimmed to the SVG frame.');
    expect(svgConstructionLinesDrawnText(3, 'en')).toBe('3 construction lines (XLINE/RAY) are drawn trimmed to the SVG frame.');
    expect(svgConstructionLinesLeftOutText(2, 'da')).toBe('2 konstruktionslinjer (XLINE/RAY) er udeladt af skærefilen, så de aldrig bliver skåret.');
    expect(svgConstructionLinesNotice(drawing([]), false, 'en')).toBeNull();
  });
});
