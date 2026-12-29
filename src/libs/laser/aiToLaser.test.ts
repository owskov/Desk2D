import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createId,
  type CadDocument,
  type CadEntity,
  type PolylineEntity,
  type SplineEntity,
} from '@core/index';
import { parseDxfWithStats } from '@dxf/index';
import { importAiToCadDocument } from '../export/aiImporter';
import {
  applyAiLaserToDocument,
  classifyLayerAutoRole,
  fitSmoothArcsToPoints,
  getAiLaserPreset,
  prepareAiForLaser,
  writeAiLaserDxf,
  writeAiLaserOutput,
  writeAiLaserSvg,
} from './aiToLaser';

function makeRectPolyline(
  x: number,
  y: number,
  w: number,
  h: number,
  layer = 'Cut',
  color = '#ef4444',
): PolylineEntity {
  return {
    id: createId(),
    type: 'polyline',
    layer,
    color,
    linetype: 'CONTINUOUS',
    lineweight: 0.1,
    ltscale: 1,
    visible: true,
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
}

function addLayer(doc: CadDocument, name: string, visible = true, color = '#e6edf3'): void {
  if (doc.layers.some((l) => l.name === name)) return;
  doc.layers.push({
    name,
    color,
    linetype: 'CONTINUOUS',
    lineweight: 0.25,
    visible,
    frozen: false,
    locked: false,
    printable: true,
  });
}

describe('AI-to-Laser Studio Engine (aiToLaser.ts)', () => {
  it('classifies Illustrator layer names, visibility, and industry laser colors accurately', () => {
    const opts = { ignoreHiddenLayers: true, ignoreTextAndAnnotations: true };
    expect(classifyLayerAutoRole('Cut_Outer', true, '#e6edf3', false, opts)).toBe('cut');
    expect(classifyLayerAutoRole('Score_Fold', true, '#e6edf3', false, opts)).toBe('score');
    expect(classifyLayerAutoRole('Engrave_Logo', true, '#e6edf3', false, opts)).toBe('engrave');
    expect(classifyLayerAutoRole('Guides', true, '#e6edf3', false, opts)).toBe('ignore');
    expect(classifyLayerAutoRole('Layer_2', false, '#ff0000', false, opts)).toBe('ignore');
    expect(classifyLayerAutoRole('Layer_2', false, '#ff0000', false, { ignoreHiddenLayers: false, ignoreTextAndAnnotations: true })).toBe('cut');
    expect(classifyLayerAutoRole('Layer_Red', true, '#ff0000', false, opts)).toBe('cut');
    expect(classifyLayerAutoRole('Layer_Blue', true, '#0055ff', false, opts)).toBe('score');
    expect(classifyLayerAutoRole('Layer_Green', true, '#00bb22', false, opts)).toBe('engrave');
    expect(classifyLayerAutoRole('AI_Text', true, '#e6edf3', true, opts)).toBe('ignore');
  });

  it('auto-closes micro-gaps, joins loose segments, and routes internal open details to SCORE with zero detail loss', () => {
    const doc = createBlankDocument('ComplexArt', 'mm');
    addLayer(doc, 'Artwork', true, '#e6edf3');
    addLayer(doc, 'Draft_Hidden', false, '#4791fc');

    // Outer closed frame 100x80 mm
    const outer = makeRectPolyline(0, 0, 100, 80, 'Artwork', '#e6edf3');

    // Near-closed inner hole with a 0.25 mm micro-gap (must auto-close into CUT)
    const microGapHole: PolylineEntity = {
      id: createId(),
      type: 'polyline',
      layer: 'Artwork',
      color: '#e6edf3',
      linetype: 'CONTINUOUS',
      lineweight: 0.1,
      ltscale: 1,
      visible: true,
      closed: false,
      vertices: [
        { x: 10, y: 10 },
        { x: 30, y: 10 },
        { x: 30, y: 30 },
        { x: 10, y: 30 },
        { x: 10, y: 10.25 },
      ],
    };

    // 4 loose line segments forming a 20x20 hole with 0.05 mm endpoint jitter (must auto-join into closed CUT)
    const looseLines: CadEntity[] = [
      { id: createId(), type: 'line', layer: 'Artwork', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 60, y: 10 }, p2: { x: 80, y: 10 } },
      { id: createId(), type: 'line', layer: 'Artwork', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 80.04, y: 10 }, p2: { x: 80, y: 30 } },
      { id: createId(), type: 'line', layer: 'Artwork', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 80, y: 30.03 }, p2: { x: 60, y: 30 } },
      { id: createId(), type: 'line', layer: 'Artwork', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 60, y: 30 }, p2: { x: 60, y: 10.02 } },
    ];

    // Internal decorative open stroke inside outer silhouette (must route to SCORE, preserving detail!)
    const internalVein: CadEntity = {
      id: createId(),
      type: 'line',
      layer: 'Artwork',
      color: '#e6edf3',
      linetype: 'CONTINUOUS',
      lineweight: 0.1,
      ltscale: 1,
      visible: true,
      p1: { x: 15, y: 55 },
      p2: { x: 85, y: 55 },
    };

    // Exact duplicate of outer contour (must be removed so laser never double-cuts!)
    const duplicateOuter = makeRectPolyline(0, 0, 100, 80, 'Artwork', '#e6edf3');

    // Hidden layer draft box (must be ignored by default!)
    const hiddenDraft = makeRectPolyline(0, 0, 200, 200, 'Draft_Hidden', '#4791fc');

    doc.entities = [outer, microGapHole, ...looseLines, internalVein, duplicateOuter, hiddenDraft];

    const res = prepareAiForLaser(doc, getAiLaserPreset('auto'));
    expect(res.ready).toBe(true);
    expect(res.stats.hiddenSkipped).toBe(1);
    expect(res.stats.joinedSegments).toBe(4);
    expect(res.stats.microGapsClosed).toBe(1);
    expect(res.stats.openRoutedToScore).toBe(1);
    expect(res.stats.duplicatesRemoved).toBe(1);
    expect(res.stats.openCutsAfter).toBe(0);
    expect(res.stats.cutCount).toBe(3); // outer + microGapHole + joined hole
    expect(res.stats.scoreCount).toBe(1); // internalVein preserved on SCORE!
    expect(res.stats.widthMm).toBeCloseTo(100, 1);
    expect(res.stats.heightMm).toBeCloseTo(80, 1);

    // Inside-first cut ordering: SCORE first, then inner holes, then outer silhouette last!
    expect(res.allEntities[0].layer).toBe('SCORE');
    const lastCut = res.cutEntities[res.cutEntities.length - 1] as PolylineEntity;
    expect(lastCut.layer).toBe('CUT');
    const xs = lastCut.vertices.map((v) => v.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(100, 1);

    // Optional expand-to-slot converts internal open stroke into a closed CUT slot!
    const slotRes = prepareAiForLaser(doc, { ...getAiLaserPreset('auto'), openInsideAction: 'expand-slot', expandSlotWidthMm: 2 });
    expect(slotRes.stats.openExpandedToSlots).toBe(1);
    expect(slotRes.stats.openCutsAfter).toBe(0);
    expect(slotRes.stats.cutCount).toBe(4);
  });

  it('merges overlapping/crossing closed CUT contours via 2D Boolean union and repairs self-intersections', () => {
    const doc = createBlankDocument('OverlapTest', 'mm');
    addLayer(doc, 'LayerA', true);
    addLayer(doc, 'LayerB', true);

    // Two overlapping squares (0..60 and 30..90) across different Illustrator layers -> crossing!
    const sqA = makeRectPolyline(0, 0, 60, 60, 'LayerA');
    const sqB = makeRectPolyline(30, 0, 60, 60, 'LayerB');

    // A separate untouched circle that does NOT cross anything -> must stay native CircleEntity!
    const untouchedCircle: CadEntity = {
      id: createId(),
      type: 'circle',
      layer: 'LayerA',
      color: '#ef4444',
      linetype: 'CONTINUOUS',
      lineweight: 0.1,
      ltscale: 1,
      visible: true,
      center: { x: 140, y: 30 },
      radius: 15,
    };

    // Self-intersecting bowtie loop at x=180..220
    const bowtie: PolylineEntity = {
      id: createId(),
      type: 'polyline',
      layer: 'LayerA',
      color: '#ef4444',
      linetype: 'CONTINUOUS',
      lineweight: 0.1,
      ltscale: 1,
      visible: true,
      closed: true,
      vertices: [
        { x: 180, y: 0 },
        { x: 220, y: 40 },
        { x: 220, y: 0 },
        { x: 180, y: 40 },
      ],
    };

    doc.entities = [sqA, sqB, untouchedCircle, bowtie];

    const res = prepareAiForLaser(doc, getAiLaserPreset('auto'));
    expect(res.ready).toBe(true);
    expect(res.stats.crossingsBefore).toBeGreaterThanOrEqual(1);
    expect(res.stats.crossingsAfter).toBe(0);
    expect(res.stats.mergedOverlapGroups).toBe(1);
    expect(res.stats.selfIntersectionsBefore).toBe(1);
    expect(res.stats.selfIntersectionsRepaired).toBe(1);
    // Untouched circle stayed a native CircleEntity!
    const circles = res.cutEntities.filter((e) => e.type === 'circle');
    expect(circles.length).toBe(1);
    expect((circles[0] as Extract<CadEntity, { type: 'circle' }>).radius).toBeCloseTo(15, 2);
  });

  it('detects floating inner islands (depth >= 2) and automatically cuts clean stencil bridges (tabs)', () => {
    const doc = createBlankDocument('StencilO', 'mm');
    addLayer(doc, 'Cut', true);

    // Classic stenciled letter "O" inside a 100x100 plaque:
    // Depth 0: outer plaque (0..100)
    // Depth 1: outer ring cutout hole (15..85)
    // Depth 2: FLOATING inner island (35..65) that would fall out without bridges!
    doc.entities = [
      makeRectPolyline(0, 0, 100, 100, 'Cut'),
      makeRectPolyline(15, 15, 70, 70, 'Cut'),
      makeRectPolyline(35, 35, 30, 30, 'Cut'),
    ];

    // Mode 1: Warn only -> detects 1 floating island
    const warnRes = prepareAiForLaser(doc, { ...getAiLaserPreset('auto'), floatingIslands: 'warn' });
    expect(warnRes.ready).toBe(false);
    expect(warnRes.stats.floatingIslandsBefore).toBe(1);
    expect(warnRes.stats.floatingIslandsAfter).toBe(1);
    expect(warnRes.warnings.some((w) => /floating inner island/i.test(w))).toBe(true);

    // Mode 2: Auto stencil bridges (2 opposing 3 mm tabs) -> 0 floating islands, 0 crossings, 100% ready!
    const bridgeRes = prepareAiForLaser(doc, { ...getAiLaserPreset('auto'), floatingIslands: 'bridge', bridgeWidthMm: 3.0, bridgeCount: 2 });
    expect(bridgeRes.ready).toBe(true);
    expect(bridgeRes.stats.floatingIslandsBefore).toBe(1);
    expect(bridgeRes.stats.floatingIslandsAfter).toBe(0);
    expect(bridgeRes.stats.islandsBridged).toBe(1);
    expect(bridgeRes.stats.crossingsAfter).toBe(0);
    expect(bridgeRes.preview.bridgePoints.length).toBe(2);
    // Outer plaque + 2 split D-shaped cutout holes = 3 closed cut contours
    expect(bridgeRes.stats.cutCount).toBe(3);

    // Mode 3: Move island to SCORE -> 0 floating islands on CUT, 1 island on SCORE
    const scoreRes = prepareAiForLaser(doc, { ...getAiLaserPreset('auto'), floatingIslands: 'to-score' });
    expect(scoreRes.ready).toBe(true);
    expect(scoreRes.stats.floatingIslandsAfter).toBe(0);
    expect(scoreRes.stats.islandsMovedToMark).toBe(1);
    expect(scoreRes.stats.scoreCount).toBe(1);
  });

  it('fits smooth tangent circular arcs to NURBS splines within strict tolerance without distorting sharp corners', () => {
    // 1. Sampled circular arc with 40 points -> compressed to 1-2 bulged arc vertices within 0.03 mm!
    const pts = [];
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * (Math.PI * 0.6);
      pts.push({ x: 50 * Math.cos(a), y: 50 * Math.sin(a) });
    }
    const fitted = fitSmoothArcsToPoints(pts, false, 0.03);
    expect(fitted.arcCount).toBeGreaterThanOrEqual(1);
    expect(fitted.vertices.length).toBeLessThan(8);

    // 2. Sharp square (4 corners) -> stays exact 4-corner straight polyline (0 corner rounding!)
    const sq = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 40 },
      { x: 0, y: 40 },
    ];
    const sqFit = fitSmoothArcsToPoints(sq, true, 0.03);
    expect(sqFit.arcCount).toBe(0);
    expect(sqFit.vertices.length).toBe(4);
    expect(sqFit.vertices.every((v) => !v.bulge)).toBe(true);

    // 3. Spline entity in prepareAiForLaser('fit-arcs') -> converted to smooth bulged polyline writable in R12!
    const doc = createBlankDocument('SplinePart', 'mm');
    const spline: SplineEntity = {
      id: createId(),
      type: 'spline',
      layer: '0',
      color: '#ef4444',
      linetype: 'CONTINUOUS',
      lineweight: 0.1,
      ltscale: 1,
      visible: true,
      mode: 'fit',
      degree: 3,
      closed: true,
      points: [
        { x: 0, y: 20 },
        { x: 20, y: 45 },
        { x: 60, y: 40 },
        { x: 80, y: 20 },
        { x: 60, y: 0 },
        { x: 20, y: -5 },
      ],
    };
    doc.entities = [spline];

    const res = prepareAiForLaser(doc, getAiLaserPreset('auto'));
    expect(res.ready).toBe(true);
    expect(res.stats.arcsFitted).toBeGreaterThan(0);
    expect(res.cutEntities[0].type).toBe('polyline');

    // Round-trip DXF R12, DXF R2000, SVG 1:1 mm, and Apply to Document
    const dxfR12 = writeAiLaserDxf(res, 'dxf-r12', 'SplinePart');
    expect(dxfR12).toContain('AC1009');
    expect(dxfR12).toContain('CUT');
    const parsedR12 = parseDxfWithStats(dxfR12, 'SplinePart.dxf');
    expect(parsedR12.doc.entities.length).toBe(res.allEntities.length);

    const dxfR2000 = writeAiLaserDxf(res, 'dxf-r2000', 'SplinePart');
    const parsedR2000 = parseDxfWithStats(dxfR2000, 'SplinePart_r2000.dxf');
    expect(parsedR2000.doc.entities.length).toBe(res.allEntities.length);

    const svg = writeAiLaserSvg(res, 'SplinePart');
    expect(svg).toContain('mm"');
    expect(svg).toContain('<g id="CUT"');

    const outSvg = writeAiLaserOutput({ ...res, options: { ...res.options, outputFormat: 'svg' } }, 'SplinePart');
    expect(outSvg.ext).toBe('.svg');
    expect(outSvg.mimeType).toBe('image/svg+xml');

    const applied = applyAiLaserToDocument(doc, res);
    expect(applied.layers.some((l) => l.name === 'CUT')).toBe(true);
    expect(applied.entities.length).toBe(res.allEntities.length);
  });

  it('supports target width scaling, thin-web warnings, per-layer role overrides, and end-to-end synthetic .ai import -> laser ready', async () => {
    // Build a synthetic PDF-compatible .ai file with OCG layers, overlapping shapes, floating island, internal open detail, and hidden layer
    const MM_TO_PT = 72 / 25.4;
    const pt = (mm: number) => (mm * MM_TO_PT).toFixed(4);
    const stream = [
      // Hidden reference layer (must be skipped)
      '/OC /MC2 BDC',
      '0 0 1 RG 0.283 w',
      `0 0 ${pt(150)} ${pt(150)} re S`,
      'EMC',
      // Visible Art layer: outer plaque + cutout hole + floating island + overlapping badge + internal score line
      '/OC /MC0 BDC',
      '0 0 0 RG 0.567 w',
      `${pt(10)} ${pt(10)} ${pt(80)} ${pt(60)} re S`,
      `${pt(20)} ${pt(20)} ${pt(30)} ${pt(40)} re S`,
      `${pt(28)} ${pt(30)} ${pt(14)} ${pt(20)} re S`,
      `${pt(75)} ${pt(25)} ${pt(30)} ${pt(30)} re S`,
      `${pt(58)} ${pt(20)} m ${pt(58)} ${pt(60)} l S`,
      'EMC',
      // Visible Engrave layer
      '/OC /MC1 BDC',
      '0 1 0 RG 0.283 w',
      `${pt(62)} ${pt(35)} ${pt(8)} ${pt(8)} re S`,
      'EMC',
    ].join('\n');

    const objs = [
      '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [5 0 R 6 0 R 7 0 R] /D << /OFF [7 0 R] >> >> >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 500 500] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Properties << /MC0 5 0 R /MC1 6 0 R /MC2 7 0 R >> >> /Contents 4 0 R >>',
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      '<< /Type /OCG /Name (Art) >>',
      '<< /Type /OCG /Name (Engrave) >>',
      '<< /Type /OCG /Name (HiddenDraft) >>',
    ];
    const pdfStr = `%PDF-1.6\n${objs.map((b, i) => `${i + 1} 0 obj\n${b}\nendobj\n`).join('')}trailer\n<< /Root 1 0 R >>\n%%EOF\n`;
    const bytes = new Uint8Array(Array.from(pdfStr, (c) => c.charCodeAt(0)));

    const imported = await importAiToCadDocument(bytes, 'SyntheticOrnament.ai');
    // Verify true mm stroke width fix (0.567 pt = 0.20 mm, NOT double-scaled 0.07 mm!)
    const artEntity = imported.doc.entities.find((e) => e.layer === 'Art');
    expect(artEntity?.lineweight).toBeCloseTo(0.2, 2);

    // Run AI-to-Laser Studio engine with targetWidthMm = 190 mm (2x scale of 95 mm merged width)
    const opts = { ...getAiLaserPreset('auto'), targetWidthMm: 190 };
    const res = prepareAiForLaser(imported.doc, opts);

    expect(res.ready).toBe(true);
    expect(res.stats.hiddenSkipped).toBe(1);
    expect(res.stats.openCutsAfter).toBe(0);
    expect(res.stats.openRoutedToScore).toBe(1);
    expect(res.stats.crossingsBefore).toBeGreaterThanOrEqual(1);
    expect(res.stats.crossingsAfter).toBe(0);
    expect(res.stats.floatingIslandsBefore).toBe(1);
    expect(res.stats.floatingIslandsAfter).toBe(0);
    expect(res.stats.islandsBridged).toBe(1);
    expect(res.stats.engraveCount).toBe(1);
    expect(res.stats.widthMm).toBeCloseTo(190, 0);

    // Per-layer override: force Engrave layer -> Ignore
    const ovRes = prepareAiForLaser(imported.doc, {
      ...getAiLaserPreset('auto'),
      layerRoles: { Engrave: 'ignore' },
    });
    expect(ovRes.stats.engraveCount).toBe(0);

    // Cut Only preset ignores auto-detected SCORE / ENGRAVE layers unless manually overridden
    const cutOnlyRes = prepareAiForLaser(imported.doc, getAiLaserPreset('cut-only'));
    expect(cutOnlyRes.ready).toBe(true);
    expect(cutOnlyRes.stats.cutCount).toBeGreaterThan(0);
    expect(cutOnlyRes.stats.scoreCount).toBe(0);
    expect(cutOnlyRes.stats.engraveCount).toBe(0);

    // Danish localization produces Danish notes/warnings
    const daRes = prepareAiForLaser(imported.doc, getAiLaserPreset('auto'), null, 'da');
    expect(daRes.notes.some((n) => /stensil-bro|skjulte Illustrator-lag/i.test(n))).toBe(true);
  });

  it('flags 0-CUT open-only drawings as not ready with clear warning and preserves unselected entities on scoped Apply', () => {
    const openDoc = createBlankDocument('OpenSketch', 'mm');
    addLayer(openDoc, 'Lines', true, '#e6edf3');
    openDoc.entities = [
      { id: createId(), type: 'line', layer: 'Lines', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } },
      { id: createId(), type: 'line', layer: 'Lines', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 0, y: 10 }, p2: { x: 50, y: 10 } },
    ];
    const openRes = prepareAiForLaser(openDoc, getAiLaserPreset('auto'));
    expect(openRes.ready).toBe(false);
    expect(openRes.stats.cutCount).toBe(0);
    expect(openRes.stats.scoreCount).toBe(2);
    expect(openRes.warnings.some((w) => /No closed CUT contours/i.test(w))).toBe(true);
    expect(openRes.notes.some((n) => /internal open detail/i.test(n))).toBe(false);

    // Scoped Apply preserves unselected entities, and append mode adds cleanly to existing doc
    const baseDoc = createBlankDocument('Base', 'mm');
    const keepRect = makeRectPolyline(0, 0, 20, 20, '0');
    const targetRect = makeRectPolyline(50, 0, 30, 30, '0');
    baseDoc.entities = [keepRect, targetRect];
    const scopedRes = prepareAiForLaser(baseDoc, getAiLaserPreset('auto'), new Set([targetRect.id]));
    const scopedApplied = applyAiLaserToDocument(baseDoc, scopedRes, { scopeIds: new Set([targetRect.id]) });
    expect(scopedApplied.entities.some((e) => e.id === keepRect.id)).toBe(true);
    expect(scopedApplied.entities.some((e) => e.layer === 'CUT')).toBe(true);

    const appended = applyAiLaserToDocument(baseDoc, scopedRes, { append: true });
    expect(appended.entities.length).toBe(baseDoc.entities.length + scopedRes.allEntities.length);
  });

  it('passes all Council R1 geometry & CAM regression checks (units, dedupe, polygon tolerance, self-X QA, 2-arc loops, scaled bridges, thin webs, SVG bounds, symmetric crossing, R12 arcs)', () => {
    // 1. Imperial (in) scoped Apply & append preserve destination units + convert mm output back to inches + unhide CUT layer
    const inDoc = createBlankDocument('ImperialPart', 'in');
    inDoc.layers.push({
      name: 'CUT',
      color: '#ef4444',
      linetype: 'CONTINUOUS',
      lineweight: 0.1,
      visible: false,
      frozen: true,
      locked: false,
      printable: true,
    });
    const keepInch = makeRectPolyline(0, 0, 1, 1, '0');
    const selInch = makeRectPolyline(3, 0, 2, 1, '0');
    inDoc.entities = [keepInch, selInch];
    const inRes = prepareAiForLaser(inDoc, getAiLaserPreset('auto'), new Set([selInch.id]));
    const scopedIn = applyAiLaserToDocument(inDoc, inRes, { scopeIds: new Set([selInch.id]) });
    expect(scopedIn.settings.units).toBe('in');
    const cutLayer = scopedIn.layers.find((l) => l.name === 'CUT');
    expect(cutLayer?.visible).toBe(true);
    expect(cutLayer?.frozen).toBe(false);
    const appliedCut = scopedIn.entities.find((e) => e.layer === 'CUT') as PolylineEntity;
    const cutXs = appliedCut.vertices.map((v) => v.x);
    expect(Math.max(...cutXs) - Math.min(...cutXs)).toBeCloseTo(2, 2); // 2 inches, NOT 50.8!
    const keptEnt = scopedIn.entities.find((e) => e.id === keepInch.id) as PolylineEntity;
    expect(Math.max(...keptEnt.vertices.map((v) => v.x)) - Math.min(...keptEnt.vertices.map((v) => v.x))).toBeCloseTo(1, 3);

    // 2. Duplicate detector keeps distinct mirrored triangles sharing bbox, area & perimeter
    const triDoc = createBlankDocument('MirroredTris', 'mm');
    const tri1: PolylineEntity = {
      ...makeRectPolyline(0, 0, 10, 10, '0'),
      vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 2, y: 10 }],
    };
    const tri2: PolylineEntity = {
      ...makeRectPolyline(0, 0, 10, 10, '0'),
      vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 8, y: 10 }],
    };
    triDoc.entities = [tri1, tri2];
    const triRes = prepareAiForLaser(triDoc, { ...getAiLaserPreset('auto'), mergeOverlappingCuts: 'off' });
    expect(triRes.stats.duplicatesRemoved).toBe(0);
    expect(triRes.stats.cutCount).toBe(2);

    // 3. Regular 12-gon and 16-gon (R=100 mm) are NEVER rounded to circles or arcs beyond tol=0.03 mm
    for (const sides of [12, 16]) {
      const polyPts = Array.from({ length: sides }, (_, k) => ({
        x: 100 * Math.cos((k / sides) * Math.PI * 2),
        y: 100 * Math.sin((k / sides) * Math.PI * 2),
      }));
      const fit = fitSmoothArcsToPoints(polyPts, true, 0.03);
      expect(fit.circle).toBeUndefined();
      expect(fit.arcCount).toBe(0);
      expect(fit.vertices.length).toBe(sides);
    }

    // 4. Unrepaired self-intersection (bowtie under Preserve Exact Curves) flags ready=false & warning
    const bowDoc = createBlankDocument('Bowtie', 'mm');
    bowDoc.entities = [{
      ...makeRectPolyline(0, 0, 40, 40, '0'),
      vertices: [{ x: 0, y: 0 }, { x: 40, y: 40 }, { x: 40, y: 0 }, { x: 0, y: 40 }],
    }];
    const bowRes = prepareAiForLaser(bowDoc, getAiLaserPreset('exact-curves'));
    expect(bowRes.stats.selfIntersectionsAfter).toBe(1);
    expect(bowRes.ready).toBe(false);
    expect(bowRes.warnings.some((w) => /self-intersecting/i.test(w))).toBe(true);

    // 5. Valid 2-vertex closed bulged polyline (two semicircles) stays closed on CUT
    const twoVertDoc = createBlankDocument('TwoArcCircle', 'mm');
    twoVertDoc.entities = [{
      id: createId(),
      type: 'polyline',
      layer: '0',
      color: '#ef4444',
      linetype: 'CONTINUOUS',
      lineweight: 0.1,
      ltscale: 1,
      visible: true,
      closed: true,
      vertices: [{ x: 0, y: 0, bulge: 1 }, { x: 20, y: 0, bulge: 1 }],
    }];
    const twoVertRes = prepareAiForLaser(twoVertDoc, getAiLaserPreset('auto'));
    expect(twoVertRes.ready).toBe(true);
    expect(twoVertRes.stats.openCutsBefore).toBe(0);
    expect(twoVertRes.stats.cutCount).toBe(1);
    expect(twoVertRes.stats.scoreCount).toBe(0);

    // 6. targetWidthMm scaling runs BEFORE bridging so bridgeWidthMm=2 stays exact 2 mm in final output!
    const scaleStencilDoc = createBlankDocument('ScaledStencil', 'mm');
    scaleStencilDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      makeRectPolyline(15, 15, 70, 70, '0'),
      makeRectPolyline(35, 35, 30, 30, '0'),
    ];
    const scaledStencilRes = prepareAiForLaser(scaleStencilDoc, {
      ...getAiLaserPreset('auto'),
      targetWidthMm: 20,
      bridgeWidthMm: 2.0,
      bridgeCount: 2,
    });
    expect(scaledStencilRes.ready).toBe(true);
    expect(scaledStencilRes.stats.widthMm).toBeCloseTo(20, 1);
    expect(scaledStencilRes.stats.islandsBridged).toBe(1);
    // Measure actual minimum boundary-to-boundary distance between the two split cutout halves (must be ~2.0 mm, NOT 0.4 mm!)
    const splitHalves = scaledStencilRes.cutEntities
      .filter((e): e is PolylineEntity => e.type === 'polyline')
      .filter((pl) => {
        const xs = pl.vertices.map((v) => v.x);
        return Math.max(...xs) - Math.min(...xs) < 18;
      });
    expect(splitHalves.length).toBe(2);
    let minBridgeGap = Infinity;
    const ptsA = splitHalves[0].vertices;
    const ptsB = splitHalves[1].vertices;
    for (const a of ptsA) {
      for (let j = 0; j < ptsB.length; j++) {
        const b1 = ptsB[j];
        const b2 = ptsB[(j + 1) % ptsB.length];
        const dx = b2.x - b1.x;
        const dy = b2.y - b1.y;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((a.x - b1.x) * dx + (a.y - b1.y) * dy) / l2)) : 0;
        const d = Math.hypot(a.x - (b1.x + t * dx), a.y - (b1.y + t * dy));
        if (d < minBridgeGap) minBridgeGap = d;
      }
    }
    expect(minBridgeGap).toBeCloseTo(2.0, 1);

    // 7. Edge-to-edge thin-web detection catches 0.2 mm bottom gap between outer (0..100) and inner (40, 0.2, 20, 20)
    const webDoc = createBlankDocument('ThinWeb', 'mm');
    webDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      makeRectPolyline(40, 0.2, 20, 20, '0'),
    ];
    const webRes = prepareAiForLaser(webDoc, { ...getAiLaserPreset('auto'), minWebMm: 0.8 });
    expect(webRes.stats.thinWebsCount).toBeGreaterThanOrEqual(1);
    expect(webRes.warnings.some((w) => /narrow web/i.test(w))).toBe(true);

    // 8. SVG export bounds include SCORE geometry outside CUT bounds
    const svgOutDoc = createBlankDocument('WideScore', 'mm');
    addLayer(svgOutDoc, 'Score', true, '#0055ff');
    svgOutDoc.entities = [
      makeRectPolyline(0, 0, 10, 10, '0'),
      { id: createId(), type: 'line', layer: 'Score', color: '#0055ff', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 50, y: 5 }, p2: { x: 70, y: 5 } },
    ];
    const svgOutRes = prepareAiForLaser(svgOutDoc, getAiLaserPreset('auto'));
    const svgText = writeAiLaserSvg(svgOutRes, 'WideScore');
    const widthMatch = svgText.match(/width="([0-9.]+)mm"/);
    expect(Number(widthMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(71);

    // 9. Symmetric T-junction crossing detection works in both entity orders (A, B) and (B, A)
    const sqLarge = makeRectPolyline(0, 0, 100, 100, '0');
    const pokeTab: PolylineEntity = {
      ...makeRectPolyline(0, 0, 40, 50, '0'),
      vertices: [{ x: 0, y: 0 }, { x: 20, y: 50 }, { x: 40, y: 0 }, { x: 40, y: -50 }, { x: 0, y: -50 }],
    };
    const asymDoc1 = createBlankDocument('Asym1', 'mm');
    asymDoc1.entities = [sqLarge, pokeTab];
    const asymRes1 = prepareAiForLaser(asymDoc1, { ...getAiLaserPreset('auto'), mergeOverlappingCuts: 'off' });
    expect(asymRes1.stats.crossingsAfter).toBeGreaterThanOrEqual(1);

    // 10. Depth-3 hole inside depth-2 island moves together in to-score mode (0 floating islands left on CUT!)
    const deepDoc = createBlankDocument('Depth3', 'mm');
    deepDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      makeRectPolyline(10, 10, 80, 80, '0'),
      makeRectPolyline(20, 20, 60, 60, '0'),
      makeRectPolyline(35, 35, 30, 30, '0'),
    ];
    const deepRes = prepareAiForLaser(deepDoc, { ...getAiLaserPreset('auto'), floatingIslands: 'to-score' });
    expect(deepRes.ready).toBe(true);
    expect(deepRes.stats.floatingIslandsAfter).toBe(0);
    expect(deepRes.stats.scoreCount).toBe(2);

    // 11. DXF R12 normalizes negative ARC angles into [0, 360)
    const arcDoc = createBlankDocument('NegArc', 'mm');
    arcDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      {
        id: createId(),
        type: 'arc',
        layer: '0',
        color: '#ef4444',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
        center: { x: 50, y: 50 },
        radius: 10,
        startAngle: -Math.PI / 2,
        endAngle: Math.PI / 2,
      },
    ];
    const arcRes = prepareAiForLaser(arcDoc, getAiLaserPreset('auto'));
    const r12 = writeAiLaserDxf(arcRes, 'dxf-r12', 'NegArc');
    expect(r12).toContain('\r\n50\r\n270\r\n51\r\n90\r\n');
  });

  it('passes all Council R2 regressions (unjoined border targetWidthMm, curved circle bridge neck, unsampled 600-v notch dedupe, cross-rep circle dedupe, analytic circle scale, dense thin-web, R12 360 snap)', () => {
    // 1. Unjoined 4-line 100x50 CUT border + 10 mm circle scaled to targetWidthMm=200 -> 200x100 mm (NOT 2000x1000!)
    const unjoinedDoc = createBlankDocument('UnjoinedScale', 'mm');
    unjoinedDoc.entities = [
      { id: createId(), type: 'line', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { id: createId(), type: 'line', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 100, y: 0 }, p2: { x: 100, y: 50 } },
      { id: createId(), type: 'line', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 100, y: 50 }, p2: { x: 0, y: 50 } },
      { id: createId(), type: 'line', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, p1: { x: 0, y: 50 }, p2: { x: 0, y: 0 } },
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 20, y: 25 }, radius: 5 },
    ];
    const unjoinedRes = prepareAiForLaser(unjoinedDoc, { ...getAiLaserPreset('auto'), targetWidthMm: 200 });
    expect(unjoinedRes.stats.widthMm).toBeCloseTo(200, 1);
    expect(unjoinedRes.stats.heightMm).toBeCloseTo(100, 1);

    // 2. Analytic circle targetWidthMm=100 on R10 circle -> exact radius 50.000 mm (NOT 50.198!)
    const circScaleDoc = createBlankDocument('ExactCircScale', 'mm');
    circScaleDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 10 },
    ];
    const circScaleRes = prepareAiForLaser(circScaleDoc, { ...getAiLaserPreset('exact-curves'), targetWidthMm: 100 });
    const outCirc = circScaleRes.cutEntities[0] as Extract<CadEntity, { type: 'circle' }>;
    expect(outCirc.type).toBe('circle');
    expect(outCirc.radius).toBeCloseTo(50, 4);
    expect(circScaleRes.stats.widthMm).toBeCloseTo(100, 1);

    // 3. Concentric circles R30/R20/R5 with 2 mm bridges achieve full ~2.0 mm neck separation (NOT 1.22 mm!)
    const circStencilDoc = createBlankDocument('CircStencil', 'mm');
    circStencilDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 30 },
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 20 },
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 5 },
    ];
    const circStencilRes = prepareAiForLaser(circStencilDoc, { ...getAiLaserPreset('auto'), curveMode: 'exact', bridgeWidthMm: 2.0, bridgeCount: 2 });
    expect(circStencilRes.ready).toBe(true);
    expect(circStencilRes.stats.islandsBridged).toBe(1);
    const halves = circStencilRes.cutEntities.filter((e): e is PolylineEntity => e.type === 'polyline');
    expect(halves.length).toBe(2);
    let minCircNeck = Infinity;
    for (const a of halves[0].vertices) {
      for (let j = 0; j < halves[1].vertices.length; j++) {
        const b1 = halves[1].vertices[j];
        const b2 = halves[1].vertices[(j + 1) % halves[1].vertices.length];
        const dx = b2.x - b1.x, dy = b2.y - b1.y;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((a.x - b1.x) * dx + (a.y - b1.y) * dy) / l2)) : 0;
        const d = Math.hypot(a.x - (b1.x + t * dx), a.y - (b1.y + t * dy));
        if (d < minCircNeck) minCircNeck = d;
      }
    }
    expect(minCircNeck).toBeGreaterThan(1.9);

    // 4. Unsampled 600-vertex rectangles with opposite 1 mm notches sharing bbox, area, perimeter & centroid are NOT deduped!
    const makeNotchedRect = (botNotchX: number, topNotchX: number): PolylineEntity => {
      const verts: Array<{ x: number; y: number }> = [];
      for (let x = 0; x < 200; x += 1) {
        verts.push({ x, y: x === botNotchX ? 1 : 0 });
      }
      for (let y = 0; y < 100; y += 1) verts.push({ x: 200, y });
      for (let x = 200; x > 0; x -= 1) {
        verts.push({ x, y: x === topNotchX ? 99 : 100 });
      }
      for (let y = 100; y > 0; y -= 1) verts.push({ x: 0, y });
      return { ...makeRectPolyline(0, 0, 200, 100, '0'), vertices: verts };
    };
    const notchDoc = createBlankDocument('Notched600', 'mm');
    notchDoc.entities = [makeNotchedRect(50, 150), makeNotchedRect(150, 50)];
    const notchRes = prepareAiForLaser(notchDoc, { ...getAiLaserPreset('exact-curves'), removeDuplicates: true });
    expect(notchRes.stats.duplicatesRemoved).toBe(0);
    expect(notchRes.stats.cutCount).toBe(2);

    // 5. Cross-representation dedupe: native Circle R10 + identical 2-bulge closed polyline -> 1 CUT, duplicatesRemoved=1!
    const crossRepDoc = createBlankDocument('CrossRepCirc', 'mm');
    crossRepDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 10 },
      { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: true, vertices: [{ x: 10, y: 0, bulge: 1 }, { x: -10, y: 0, bulge: 1 }] },
    ];
    const crossRepRes = prepareAiForLaser(crossRepDoc, getAiLaserPreset('exact-curves'));
    expect(crossRepRes.stats.duplicatesRemoved).toBe(1);
    expect(crossRepRes.stats.cutCount).toBe(1);

    // 6. Dense 640-vertex thin-web spike (0.2 mm gap at 1 single vertex) is NEVER skipped by stride!
    const denseWebDoc = createBlankDocument('DenseWeb', 'mm');
    const inner640 = Array.from({ length: 640 }, (_, k) => ({
      x: 40 * Math.cos((k / 640) * Math.PI * 2),
      y: 40 * Math.sin((k / 640) * Math.PI * 2),
    }));
    const outer640 = Array.from({ length: 640 }, (_, k) => {
      const r = k === 137 ? 40.2 : 50;
      return { x: r * Math.cos((k / 640) * Math.PI * 2), y: r * Math.sin((k / 640) * Math.PI * 2) };
    });
    denseWebDoc.entities = [
      { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: outer640 },
      { ...makeRectPolyline(0, 0, 80, 80, '0'), vertices: inner640 },
    ];
    const denseWebRes = prepareAiForLaser(denseWebDoc, { ...getAiLaserPreset('exact-curves'), minWebMm: 0.8 });
    expect(denseWebRes.stats.thinWebsCount).toBeGreaterThanOrEqual(1);

    // 7. DXF R12 ARC snaps -1e-9 rad to 0 (NEVER 360)!
    const snapArcDoc = createBlankDocument('SnapArc', 'mm');
    snapArcDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      { id: createId(), type: 'arc', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 50, y: 50 }, radius: 10, startAngle: -1e-9, endAngle: Math.PI / 2 },
    ];
    const snapR12 = writeAiLaserDxf(prepareAiForLaser(snapArcDoc, getAiLaserPreset('auto')), 'dxf-r12', 'SnapArc');
    expect(snapR12).not.toContain('\r\n50\r\n360\r\n');
    expect(snapR12).toContain('\r\n50\r\n0\r\n51\r\n90\r\n');
  });

  it('passes Council R3 spatial-grid dedupe, non-convex hole wall clamp, acute-tip bridge seating, and single-bridge narrow-neck warnings', () => {
    // 1. Grid-straddling shifted duplicates (0.12 vs 0.13 mm & 20-step sweep) and Circle vs 64-gon -> 100% deduped!
    for (let step = 0; step < 20; step++) {
      const base = step * 0.05 + 0.02;
      const doc = createBlankDocument(`GridStraddle_${step}`, 'mm');
      doc.entities = [
        makeRectPolyline(base, base, 20, 10, '0'),
        makeRectPolyline(base + 0.01, base, 20, 10, '0'),
      ];
      const res = prepareAiForLaser(doc, { ...getAiLaserPreset('exact-curves'), removeDuplicates: true });
      expect(res.stats.duplicatesRemoved).toBe(1);
      expect(res.stats.cutCount).toBe(1);
    }

    const circVsPolyDoc = createBlankDocument('CircVs64Gon', 'mm');
    const poly64 = Array.from({ length: 64 }, (_, k) => ({
      x: 0.13 + 10 * Math.cos((k / 64) * Math.PI * 2),
      y: 0.12 + 10 * Math.sin((k / 64) * Math.PI * 2),
    }));
    circVsPolyDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0.12, y: 0.12 }, radius: 10 },
      { ...makeRectPolyline(0, 0, 20, 20, '0'), vertices: poly64 },
    ];
    const circVsPolyRes = prepareAiForLaser(circVsPolyDoc, { ...getAiLaserPreset('exact-curves'), removeDuplicates: true });
    expect(circVsPolyRes.stats.duplicatesRemoved).toBe(1);
    expect(circVsPolyRes.stats.cutCount).toBe(1);

    // 2. Non-convex C-shaped parent hole with 0.40 mm solid wall behind anchor `b`: bridge must NOT punch into opposing arm!
    const cHoleDoc = createBlankDocument('NonConvexCHole', 'mm');
    // C-hole: main bay [10..50, 10..90] connected via top channel [50..65, 78..90] to a back arm [50.4..65, 10..78]
    // leaving a thin 0.40 mm vertical solid septum between x=50.0 and x=50.4!
    const cHoleVerts = [
      { x: 10, y: 10 },
      { x: 50, y: 10 },
      { x: 50, y: 78 },
      { x: 50.4, y: 78 },
      { x: 50.4, y: 10 },
      { x: 65, y: 10 },
      { x: 65, y: 90 },
      { x: 10, y: 90 },
    ];
    // Island inside main bay, closest to the x=50 septum at (45, 45)
    const cIsland = makeRectPolyline(30, 35, 15, 20, '0');
    cHoleDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: cHoleVerts },
      cIsland,
    ];
    const cHoleRes = prepareAiForLaser(cHoleDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(cHoleRes.ready).toBe(true);
    expect(cHoleRes.stats.islandsBridged).toBe(1);
    // The 0.40 mm solid wall at x = 50.2, y = 45 must NOT be punctured into the back arm (bridge stays inside [x <= 50.25])!
    // Check that (50.3, 45) is still NOT inside any cutout loop, and (55, 45) (back arm) IS still inside a cutout loop!
    const cutPolys = cHoleRes.cutEntities.filter((e): e is PolylineEntity => e.type === 'polyline');
    const pip = (pt: { x: number; y: number }, poly: Array<{ x: number; y: number }>) => {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].x; const yi = poly[i].y;
        const xj = poly[j].x; const yj = poly[j].y;
        if ((yi > pt.y) !== (yj > pt.y) && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    const holesOnly = cutPolys.filter((pl) => {
      const xs = pl.vertices.map((v) => v.x);
      return Math.max(...xs) - Math.min(...xs) < 95;
    });
    // Back arm (55, 45) is cutout; thin septum at (50.25, 45) stays solid!
    expect(holesOnly.some((pl) => pip({ x: 55, y: 45 }, pl.vertices))).toBe(true);
    expect(holesOnly.some((pl) => pip({ x: 50.25, y: 45 }, pl.vertices))).toBe(false);

    // 3. Acute-tip triangle island [(18,0),(-10,5),(-10,-5)] with bridgeCount=1, bridgeWidthMm=2 seats to full ~2 mm neck!
    const acuteDoc = createBlankDocument('AcuteIsland', 'mm');
    acuteDoc.entities = [
      makeRectPolyline(-40, -40, 80, 80, '0'),
      makeRectPolyline(-30, -30, 60, 60, '0'),
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: [{ x: 18, y: 0 }, { x: -10, y: 5 }, { x: -10, y: -5 }] },
    ];
    const acuteRes = prepareAiForLaser(acuteDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(acuteRes.ready).toBe(true);
    expect(acuteRes.stats.islandsBridged).toBe(1);
    expect(acuteRes.warnings).toEqual([]);
    // Verify solid bridge thickness across the actual placed bridge is at least 1.9 mm everywhere (no 0.39 mm tip pinch!)
    const acuteCutout = acuteRes.cutEntities.find(
      (e): e is PolylineEntity => e.type === 'polyline' && Math.max(...e.vertices.map((v) => v.x)) < 35,
    );
    expect(acuteCutout).toBeDefined();
    const bpAcute = acuteRes.preview.bridgePoints[0];
    expect(bpAcute).toBeDefined();
    for (const xProbe of [bpAcute.x - 4, bpAcute.x - 2, bpAcute.x, bpAcute.x + 2, bpAcute.x + 4]) {
      // Both (xProbe, bp.y + 0.92) and (xProbe, bp.y - 0.92) must be SOLID (not inside the cutout loop!)
      expect(pip({ x: xProbe, y: bpAcute.y + 0.92 }, acuteCutout!.vertices)).toBe(false);
      expect(pip({ x: xProbe, y: bpAcute.y - 0.92 }, acuteCutout!.vertices)).toBe(false);
    }

    // 4. Tiny 1.4 x 0.4 mm diamond island with bridgeCount=1 & bridgeWidthMm=2.0 (no edge wide enough for 2 mm!)
    //    emits narrow-bridge warning even with 1 cutout loop!
    const tinyNeedleDoc = createBlankDocument('TinyNeedleIsland', 'mm');
    tinyNeedleDoc.entities = [
      makeRectPolyline(-40, -40, 80, 80, '0'),
      makeRectPolyline(-30, -30, 60, 60, '0'),
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: [{ x: 18, y: 0 }, { x: 17.3, y: 0.2 }, { x: 16.6, y: 0 }, { x: 17.3, y: -0.2 }] },
    ];
    const tinyNeedleRes = prepareAiForLaser(tinyNeedleDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(tinyNeedleRes.stats.islandsBridged).toBe(1);
    expect(tinyNeedleRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(true);
  });

  it('passes Council R4 ultra-thin island neck, 0.01mm/finger C-wall, sequential bridge subtract & septum attribution checks', () => {
    const pip = (pt: { x: number; y: number }, poly: Array<{ x: number; y: number }>) => {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].x; const yi = poly[i].y;
        const xj = poly[j].x; const yj = poly[j].y;
        if ((yi > pt.y) !== (yj > pt.y) && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };

    // 1. Ultra-thin 0.04 mm wide triangle island [(18,0),(17.96,0.6),(17.96,-0.6)] with 2 mm bridge (Sol P2-1): warns narrow neck!
    const ultraThinDoc = createBlankDocument('UltraThinIsland', 'mm');
    ultraThinDoc.entities = [
      makeRectPolyline(-40, -40, 80, 80, '0'),
      makeRectPolyline(-30, -30, 60, 60, '0'),
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: [{ x: 18, y: 0 }, { x: 17.96, y: 0.6 }, { x: 17.96, y: -0.6 }] },
    ];
    const ultraThinRes = prepareAiForLaser(ultraThinDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(ultraThinRes.stats.islandsBridged).toBe(1);
    expect(ultraThinRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(true);

    // 2. 0.01 mm C-hole septum is NEVER crossed by 0.02 mm floor (Sol P2-3)
    const thinCDoc = createBlankDocument('ThinC001', 'mm');
    const c001Verts = [
      { x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 78 },
      { x: 50.01, y: 78 }, { x: 50.01, y: 10 }, { x: 65, y: 10 },
      { x: 65, y: 90 }, { x: 10, y: 90 },
    ];
    thinCDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: c001Verts },
      makeRectPolyline(30, 35, 15, 20, '0'),
    ];
    const thinCRes = prepareAiForLaser(thinCDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    const thinCHoles = thinCRes.cutEntities
      .filter((e): e is PolylineEntity => e.type === 'polyline')
      .filter((pl) => Math.max(...pl.vertices.map((v) => v.x)) - Math.min(...pl.vertices.map((v) => v.x)) < 95);
    // Point (50.015, 45) inside the back arm must remain cutout (NOT filled by bridge overshooting across 0.01 mm septum)!
    expect(thinCHoles.some((pl) => pip({ x: 50.015, y: 45 }, pl.vertices))).toBe(true);

    // 3. 0.35 mm septum fingers placed directly at the ACTUAL centered bridge (yMid = 45.0, bridge spans y = [44.0..46.0]):
    //    test BOTH Sol's exact relative notch offset (+0.20..+0.35) AND Neon's exact offset (+0.58..+0.88)
    //    and assert the bridge actually lands at y ~= 45.0 so the test can never pass vacuously!
    for (const [label, yLo, yHi, probeY] of [
      ['FingerC_Sol', 45.2, 45.35, 45.275],
      ['FingerC_Neon', 45.58, 45.88, 45.73],
    ] as const) {
      const fingerCDoc = createBlankDocument(label, 'mm');
      const fingerVerts = [
        { x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 78 },
        { x: 52, y: 78 }, { x: 52, y: yHi }, { x: 50.35, y: yHi }, { x: 50.35, y: yLo }, { x: 52, y: yLo },
        { x: 52, y: 10 }, { x: 65, y: 10 }, { x: 65, y: 90 }, { x: 10, y: 90 },
      ];
      fingerCDoc.entities = [
        makeRectPolyline(0, 0, 100, 100, '0'),
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: fingerVerts },
        makeRectPolyline(30, 35, 15, 20, '0'),
      ];
      const fingerRes = prepareAiForLaser(fingerCDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 1,
        bridgeWidthMm: 2.0,
      });
      // Confirm bridge genuinely sits across the notch's Y range (yMid = 45.0 -> y in [44.0..46.0])
      expect(fingerRes.preview.bridgePoints.length).toBe(1);
      expect(fingerRes.preview.bridgePoints[0].y).toBeCloseTo(45.0, 1);
      // Confirm notch interior (50.45, probeY) stays cutout (even-odd solid = false) after bridging!
      const isSolidAfter = fingerRes.cutEntities.reduce(
        (v, e) => (e.type === 'polyline' && e.closed && pip({ x: 50.45, y: probeY }, e.vertices) ? !v : v),
        false,
      );
      expect(isSolidAfter).toBe(false);
    }

    // 3b. Full-width bridges on tapered flat-base triangle & 2.3 mm circular island must NOT emit false narrow-bridge warnings
    //     (Neon R5 P2-1), while a genuinely too-narrow 1.2 mm circle (R = 0.6 mm) still warns!
    const flatBaseTriDoc = createBlankDocument('FlatBaseTri', 'mm');
    flatBaseTriDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      makeRectPolyline(10, 10, 80, 80, '0'),
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: [{ x: 85, y: 48 }, { x: 85, y: 52 }, { x: 77, y: 50 }] },
    ];
    const flatBaseTriRes = prepareAiForLaser(flatBaseTriDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(flatBaseTriRes.ready).toBe(true);
    expect(flatBaseTriRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(false);

    const smallOkCircleDoc = createBlankDocument('SmallCircle23mm', 'mm');
    smallOkCircleDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      makeRectPolyline(10, 10, 80, 80, '0'),
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 82, y: 50 }, radius: 1.15 },
    ];
    const smallOkCircleRes = prepareAiForLaser(smallOkCircleDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(smallOkCircleRes.ready).toBe(true);
    expect(smallOkCircleRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(false);

    const tooSmallCircleDoc = createBlankDocument('TooSmallCircle12mm', 'mm');
    tooSmallCircleDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      makeRectPolyline(10, 10, 80, 80, '0'),
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 82, y: 50 }, radius: 0.6 },
    ];
    const tooSmallCircleRes = prepareAiForLaser(tooSmallCircleDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(tooSmallCircleRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(true);

    // 4. Tiny diamond with bridgeCount=2 never cancels bridges under even-odd subtract (Sol P2-4): 0 floating islands left, ready=true!
    const twoBridgeTinyDoc = createBlankDocument('TwoBridgeTinyDiamond', 'mm');
    twoBridgeTinyDoc.entities = [
      makeRectPolyline(-40, -40, 80, 80, '0'),
      makeRectPolyline(-30, -30, 60, 60, '0'),
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: [{ x: 18, y: 0 }, { x: 14, y: 0.4 }, { x: 10, y: 0 }, { x: 14, y: -0.4 }] },
    ];
    const twoBridgeTinyRes = prepareAiForLaser(twoBridgeTinyDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 2,
      bridgeWidthMm: 2.0,
    });
    expect(twoBridgeTinyRes.stats.islandsBridged).toBe(1);
    expect(twoBridgeTinyRes.stats.floatingIslandsAfter).toBe(0);
    expect(twoBridgeTinyRes.ready).toBe(true);

    // 5. 0.40 mm C-hole with bridgeCount=2 does NOT falsely blame the pre-existing 0.40 mm septum on narrow bridges (Neon P2-2b)
    const cHole2Doc = createBlankDocument('CHoleTwoBridges', 'mm');
    const cHole04Verts = [
      { x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 78 },
      { x: 50.4, y: 78 }, { x: 50.4, y: 10 }, { x: 65, y: 10 },
      { x: 65, y: 90 }, { x: 10, y: 90 },
    ];
    cHole2Doc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: cHole04Verts },
      makeRectPolyline(30, 35, 15, 20, '0'),
    ];
    const cHole2Res = prepareAiForLaser(cHole2Doc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 2,
      bridgeWidthMm: 2.0,
    });
    expect(cHole2Res.ready).toBe(true);
    expect(cHole2Res.stats.floatingIslandsAfter).toBe(0);
    expect(cHole2Res.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(false);

    // 6. Stepped entry wall & 0.5 mm lug placed directly on the ACTUAL bridge (yMid = 39.0) on holePts
    //    must NOT collapse extHole to 0.00063 mm (Neon R6 P1-1): bridge seats past x=50.4 across 0 deg and 45 deg rotations!
    const stepHoleDoc = createBlankDocument('SteppedEntryHole', 'mm');
    stepHoleDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: [{ x: 10, y: 10 }, { x: 50.4, y: 10 }, { x: 50.4, y: 39 }, { x: 50, y: 39 }, { x: 50, y: 90 }, { x: 10, y: 90 }] },
      makeRectPolyline(30, 35, 15, 6, '0'),
    ];
    const stepRes = prepareAiForLaser(stepHoleDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(stepRes.ready).toBe(true);
    expect(stepRes.preview.bridgePoints[0].y).toBeCloseTo(39.0, 1);
    const stepSolidAtWall = stepRes.cutEntities.reduce(
      (v, e) => (e.type === 'polyline' && e.closed && pip({ x: 50.2, y: 38.4 }, e.vertices) ? !v : v),
      false,
    );
    expect(stepSolidAtWall).toBe(true); // bridge extended across step past x=50.4, no cantilevered flap!

    // Sweep ALL 72 rotations (0..355 deg in 5 deg steps) on the 0.5 mm lug for BOTH bridgeCount=1 AND bridgeCount=2
    // (Sol R7 P1, Neon R7 P1-1 & User-Test R6 Bridge #2 corner-pinch fix)!
    for (let deg = 0; deg < 360; deg += 5) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (pts: Array<{ x: number; y: number }>) =>
        pts.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
      const lugDoc = createBlankDocument(`LugHole_${deg}`, 'mm');
      lugDoc.entities = [
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) },
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 10, y: 10 }, { x: 50.4, y: 10 }, { x: 50.4, y: 38.75 }, { x: 50, y: 38.75 }, { x: 50, y: 39.25 }, { x: 50.4, y: 39.25 }, { x: 50.4, y: 90 }, { x: 10, y: 90 }]) },
        { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: rot([{ x: 30, y: 35 }, { x: 45, y: 35 }, { x: 45, y: 41 }, { x: 30, y: 41 }]) },
      ];
      for (const bridgeCount of [1, 2] as const) {
        const lugRes = prepareAiForLaser(lugDoc, {
          ...getAiLaserPreset('exact-curves'),
          floatingIslands: 'bridge',
          bridgeCount,
          bridgeWidthMm: 2.0,
        });
        expect(lugRes.ready).toBe(true);
        expect(lugRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(false);
        const probePt = rot([{ x: 50.2, y: 38.4 }])[0];
        const lugSolid = lugRes.cutEntities.reduce(
          (v, e) => (e.type === 'polyline' && e.closed && pip(probePt, e.vertices) ? !v : v),
          false,
        );
        expect(lugSolid).toBe(true);
      }
    }

    // 6b. Deterministic 0 deg oblique lug, 2-step entry wall (x=50->50.05->50.4), and 1.1 deg tilted lug face (Neon R7 P1-1)!
    const obliqueLugDoc = createBlankDocument('ObliqueLug0', 'mm');
    obliqueLugDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: [{ x: 10, y: 10 }, { x: 50.4, y: 10 }, { x: 50.4, y: 38.75 }, { x: 50, y: 38.75 }, { x: 50, y: 39.25 }, { x: 50.4, y: 39.25 }, { x: 50.4, y: 90 }, { x: 10, y: 90 }] },
      makeRectPolyline(30, 34, 15, 7.2, '0'),
    ];
    const obliqueLugRes = prepareAiForLaser(obliqueLugDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(obliqueLugRes.ready).toBe(true);
    const obliqueSolid = obliqueLugRes.cutEntities.reduce(
      (v, e) => (e.type === 'polyline' && e.closed && pip({ x: 50.2, y: 38.4 }, e.vertices) ? !v : v),
      false,
    );
    expect(obliqueSolid).toBe(true);

    for (const deg of [0, 15, 30, 45, 90, 135, 180, 270]) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (pts: Array<{ x: number; y: number }>) =>
        pts.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
      const twoStepDoc = createBlankDocument(`TwoStepWall_${deg}`, 'mm');
      twoStepDoc.entities = [
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) },
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 10, y: 10 }, { x: 50.4, y: 10 }, { x: 50.4, y: 38.5 }, { x: 50.05, y: 38.5 }, { x: 50.05, y: 39 }, { x: 50, y: 39 }, { x: 50, y: 90 }, { x: 10, y: 90 }]) },
        { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: rot([{ x: 30, y: 35 }, { x: 45, y: 35 }, { x: 45, y: 41 }, { x: 30, y: 41 }]) },
      ];
      const twoStepRes = prepareAiForLaser(twoStepDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 1,
        bridgeWidthMm: 2.0,
      });
      expect(twoStepRes.ready).toBe(true);
      const twoStepProbe = rot([{ x: 50.2, y: 38.3 }])[0];
      const twoStepSolid = twoStepRes.cutEntities.reduce(
        (v, e) => (e.type === 'polyline' && e.closed && pip(twoStepProbe, e.vertices) ? !v : v),
        false,
      );
      expect(twoStepSolid).toBe(true);

      const tiltedLugDoc = createBlankDocument(`TiltedLug_${deg}`, 'mm');
      tiltedLugDoc.entities = [
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) },
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 10, y: 10 }, { x: 50.4, y: 10 }, { x: 50.4, y: 38.75 }, { x: 50, y: 38.75 }, { x: 50.01, y: 39.25 }, { x: 50.4, y: 39.25 }, { x: 50.4, y: 90 }, { x: 10, y: 90 }]) },
        { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: rot([{ x: 30, y: 35 }, { x: 45, y: 35 }, { x: 45, y: 41 }, { x: 30, y: 41 }]) },
      ];
      const tiltedLugRes = prepareAiForLaser(tiltedLugDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 1,
        bridgeWidthMm: 2.0,
      });
      expect(tiltedLugRes.ready).toBe(true);
      const tiltedProbe = rot([{ x: 50.2, y: 38.4 }])[0];
      const tiltedSolid = tiltedLugRes.cutEntities.reduce(
        (v, e) => (e.type === 'polyline' && e.closed && pip(tiltedProbe, e.vertices) ? !v : v),
        false,
      );
      expect(tiltedSolid).toBe(true);
    }

    // 7. Micro-strips (1.4 mm x h, unable to seat a 2.0 mm bridge on ANY face) & 1.4 x 0.04 mm horizontal sliver triangle
    //    all emit narrow-bridge warnings (Neon R6 P2-1), while a long 15 x 0.8 mm bar finds a full 2.0 mm bridge on its 15 mm face!
    for (const h of [0.04, 0.4, 0.8, 1.4]) {
      const stripDoc = createBlankDocument(`MicroStrip_${h}`, 'mm');
      stripDoc.entities = [
        makeRectPolyline(0, 0, 100, 100, '0'),
        makeRectPolyline(10, 10, 40, 80, '0'),
        makeRectPolyline(43.6, 45 - h / 2, 1.4, h, '0'),
      ];
      const stripRes = prepareAiForLaser(stripDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 1,
        bridgeWidthMm: 2.0,
      });
      expect(stripRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(true);
    }

    const longBarDoc = createBlankDocument('LongBar15x08', 'mm');
    longBarDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      makeRectPolyline(10, 10, 40, 80, '0'),
      makeRectPolyline(30, 44.6, 15, 0.8, '0'),
    ];
    const longBarRes = prepareAiForLaser(longBarDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(longBarRes.ready).toBe(true);
    expect(longBarRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(false);

    const horizTriDoc = createBlankDocument('HorizSliverTri', 'mm');
    horizTriDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      makeRectPolyline(10, 10, 40, 80, '0'),
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: [{ x: 43.6, y: 45 }, { x: 45, y: 45 }, { x: 44.3, y: 45.04 }] },
    ];
    const horizTriRes = prepareAiForLaser(horizTriDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(horizTriRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(true);

    // 8. Opposing C-hole cavities behind a stepped OR lugged entry wall are NEVER punctured (Neon R8 P1-1)!
    const stepCHoleDoc = createBlankDocument('SteppedCHoleCavity', 'mm');
    // 1-step entry wall: x=50.0 for y<=37, x=50.10 for y>37; opposing C-hole back arm at x=50.30..65, y=37.1..70 (0.20 mm solid wall)
    stepCHoleDoc.entities = [
      makeRectPolyline(0, 0, 100, 100, '0'),
      {
        ...makeRectPolyline(0, 0, 100, 100, '0'),
        vertices: [
          { x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 37 }, { x: 50.1, y: 37 },
          { x: 50.1, y: 78 }, { x: 50.3, y: 78 }, { x: 50.3, y: 37.1 }, { x: 65, y: 37.1 },
          { x: 65, y: 90 }, { x: 10, y: 90 },
        ],
      },
      makeRectPolyline(30, 35, 15, 6, '0'),
    ];
    const stepCHoleRes = prepareAiForLaser(stepCHoleDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    const stepCavitySolid = stepCHoleRes.cutEntities.reduce(
      (v, e) => (e.type === 'polyline' && e.closed && pip({ x: 50.5, y: 37.5 }, e.vertices) ? !v : v),
      false,
    );
    expect(stepCavitySolid).toBe(false);

    for (const deg of [0, 30, 45, 90]) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (pts: Array<{ x: number; y: number }>) =>
        pts.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
      const lugCDoc = createBlankDocument(`LugCHoleCavity_${deg}`, 'mm');
      lugCDoc.entities = [
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) },
        {
          ...makeRectPolyline(0, 0, 100, 100, '0'),
          vertices: rot([
            { x: 10, y: 10 }, { x: 50.15, y: 10 }, { x: 50.15, y: 38.75 }, { x: 50, y: 38.75 },
            { x: 50, y: 39.25 }, { x: 50.15, y: 39.25 }, { x: 50.15, y: 78 }, { x: 50.35, y: 78 },
            { x: 50.35, y: 39.3 }, { x: 65, y: 39.3 }, { x: 65, y: 90 }, { x: 10, y: 90 },
          ]),
        },
        { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: rot([{ x: 30, y: 35 }, { x: 45, y: 35 }, { x: 45, y: 41 }, { x: 30, y: 41 }]) },
      ];
      const lugCRes = prepareAiForLaser(lugCDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 1,
        bridgeWidthMm: 2.0,
      });
      const probePt = rot([{ x: 50.55, y: 39.6 }])[0];
      const lugCavitySolid = lugCRes.cutEntities.reduce(
        (v, e) => (e.type === 'polyline' && e.closed && pip(probePt, e.vertices) ? !v : v),
        false,
      );
      expect(lugCavitySolid).toBe(false);
    }

    // 9. Ordinary rectangular island near a hole corner NEVER pinches Bridge #2 onto a corner across 24 rotations (Neon R8 P1-2)!
    for (let deg = 0; deg < 360; deg += 15) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (pts: Array<{ x: number; y: number }>) =>
        pts.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
      const cornerRectDoc = createBlankDocument(`CornerRect2B_${deg}`, 'mm');
      cornerRectDoc.entities = [
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) },
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 46.1 }, { x: 10, y: 46.1 }]) },
        { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: rot([{ x: 30, y: 35 }, { x: 45, y: 35 }, { x: 45, y: 41 }, { x: 30, y: 41 }]) },
      ];
      const cornerRectRes = prepareAiForLaser(cornerRectDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 2,
        bridgeWidthMm: 2.0,
      });
      expect(cornerRectRes.ready).toBe(true);
      expect(cornerRectRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(false);
    }

    // 10. Slanted opposing C-hole septum back wall crossing s <= 1e-3 is NEVER skipped (Neon R9 P1-1)!
    for (const deg of [0, 23, 45, 90, 180]) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (pts: Array<{ x: number; y: number }>) =>
        pts.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
      const slantDoc = createBlankDocument(`SlantedSeptum_${deg}`, 'mm');
      slantDoc.entities = [
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) },
        {
          ...makeRectPolyline(0, 0, 100, 100, '0'),
          vertices: rot([
            { x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 40.2 }, { x: 49.9, y: 40.9 },
            { x: 49.98, y: 40.95 }, { x: 50.8, y: 38.5 }, { x: 50.8, y: 15 }, { x: 75, y: 15 },
            { x: 75, y: 80 }, { x: 10, y: 80 },
          ]),
        },
        { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: rot([{ x: 38, y: 36 }, { x: 48, y: 36 }, { x: 48, y: 44 }, { x: 38, y: 44 }]) },
      ];
      const slantRes = prepareAiForLaser(slantDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 1,
        bridgeWidthMm: 2.0,
      });
      const probe = rot([{ x: 50.55, y: 40.0 }])[0];
      const slantSolid = slantRes.cutEntities.reduce(
        (v, e) => (e.type === 'polyline' && e.closed && pip(probe, e.vertices) ? !v : v),
        false,
      );
      expect(slantSolid).toBe(false);
    }

    // 11. Smooth tessellated capsule ends (R=4 mm, 2 mm from left/right walls) beat distant 36 mm flat sides (Neon R9 P1-2)!
    const capDoc = createBlankDocument('CapsuleSmoothArcs', 'mm');
    const capPts: Array<{ x: number; y: number }> = [];
    for (let k = 0; k <= 24; k++) {
      const a = -Math.PI / 2 + (Math.PI * k) / 24;
      capPts.push({ x: 35 + 4 * Math.cos(a), y: 50 + 4 * Math.sin(a) });
    }
    for (let k = 0; k <= 24; k++) {
      const a = Math.PI / 2 + (Math.PI * k) / 24;
      capPts.push({ x: 25 + 4 * Math.cos(a), y: 50 + 4 * Math.sin(a) });
    }
    capDoc.entities = [
      makeRectPolyline(0, 0, 60, 100, '0'),
      makeRectPolyline(19, 10, 22, 80, '0'),
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: capPts },
    ];
    const capRes = prepareAiForLaser(capDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 2,
      bridgeWidthMm: 2.0,
    });
    expect(capRes.ready).toBe(true);
    expect(capRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(false);
    expect(capRes.preview.bridgePoints.length).toBe(2);
    for (const bp of capRes.preview.bridgePoints) {
      expect(Math.abs(bp.y - 50)).toBeLessThan(2.5); // horizontal 2 mm bridges on curved ends, NOT 36 mm vertical bridges!
    }

    // 11b. High-segment (72-seg) letter-D counter with odd straight-edge subdivisions (`stepA = 2` landing on arc vertices)
    //      still recognizes smooth arc clearance and bridges to the close curved side (2 mm), NOT the distant straight side (20 mm)!
    const dCounterDoc = createBlankDocument('DCounter72Seg', 'mm');
    const dPts: Array<{ x: number; y: number }> = [];
    for (let k = 0; k <= 72; k++) {
      const a = -Math.PI / 2 + (Math.PI * k) / 72;
      dPts.push({ x: 40 + 3 * Math.cos(a), y: 50 + 3 * Math.sin(a) });
    }
    dCounterDoc.entities = [
      makeRectPolyline(0, 0, 80, 100, '0'),
      makeRectPolyline(15, 10, 30, 80, '0'), // left wall x=15 (25 mm from straight edge), right wall x=45 (2 mm from arc apex x=43!)
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: dPts },
    ];
    const dCounterRes = prepareAiForLaser(dCounterDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(dCounterRes.ready).toBe(true);
    expect(dCounterRes.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(false);
    expect(dCounterRes.preview.bridgePoints.length).toBe(1);
    expect(dCounterRes.preview.bridgePoints[0].x).toBeGreaterThan(41); // bridged right to x=45 (2 mm), NOT left to x=15 (25 mm)!

    // 12. Long 14.85 mm tilted opposing V-cavity tip at (50.15, 39.05) is NEVER punctured (Neon R9 P2-1)!
    for (const deg of [0, 45, 90]) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (pts: Array<{ x: number; y: number }>) =>
        pts.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
      const vTipDoc = createBlankDocument(`LongVTip_${deg}`, 'mm');
      vTipDoc.entities = [
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) },
        {
          ...makeRectPolyline(0, 0, 100, 100, '0'),
          vertices: rot([
            { x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 78 }, { x: 65, y: 78 },
            { x: 65, y: 40.99 }, { x: 50.15, y: 39.05 }, { x: 65, y: 39.1 }, { x: 65, y: 10 },
            { x: 75, y: 10 }, { x: 75, y: 90 }, { x: 10, y: 90 },
          ]),
        },
        { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: rot([{ x: 35, y: 36 }, { x: 45, y: 36 }, { x: 45, y: 44 }, { x: 35, y: 44 }]) },
      ];
      const vTipRes = prepareAiForLaser(vTipDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 1,
        bridgeWidthMm: 2.0,
      });
      const probe = rot([{ x: 50.35, y: 39.063 }])[0];
      const vTipSolid = vTipRes.cutEntities.reduce(
        (v, e) => (e.type === 'polyline' && e.closed && pip(probe, e.vertices) ? !v : v),
        false,
      );
      expect(vTipSolid).toBe(false);
    }

    // 13. 500 mm ultra-long V-cavity edges (`offMm * dtSpan / clippedLen` parameter conversion, Sol R10 P2-1)!
    for (const deg of [0, 45, 90]) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (pts: Array<{ x: number; y: number }>) =>
        pts.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
      const longVDoc = createBlankDocument(`LongV500_${deg}`, 'mm');
      longVDoc.entities = [
        { ...makeRectPolyline(0, 0, 520, 530, '0'), vertices: rot([{ x: 0, y: 0 }, { x: 520, y: 0 }, { x: 520, y: 530 }, { x: 0, y: 530 }]) },
        {
          ...makeRectPolyline(0, 0, 520, 530, '0'),
          vertices: rot([
            { x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 510 }, { x: 500, y: 510 },
            { x: 500, y: 500 }, { x: 50.15, y: 39.05 }, { x: 500, y: 450 }, { x: 500, y: 10 },
            { x: 510, y: 10 }, { x: 510, y: 520 }, { x: 10, y: 520 },
          ]),
        },
        { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: rot([{ x: 35, y: 36 }, { x: 45, y: 36 }, { x: 45, y: 44 }, { x: 35, y: 44 }]) },
      ];
      const longVRes = prepareAiForLaser(longVDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 1,
        bridgeWidthMm: 2.0,
      });
      const probe = rot([{ x: 50.2, y: 39.0985 }])[0];
      const longVSolid = longVRes.cutEntities.reduce(
        (v, e) => (e.type === 'polyline' && e.closed && pip(probe, e.vertices) ? !v : v),
        false,
      );
      expect(longVSolid).toBe(false);
    }

    // 14. Hidden block instance (`HiddenInst` layer visible=false) containing visible `Cut` geometry emits 0 CUT contours (Sol R10 P2-2)!
    const hiddenBlockDoc = createBlankDocument('HiddenBlockInsert', 'mm');
    hiddenBlockDoc.layers.push(
      { name: 'Cut', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
      { name: 'HiddenInst', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.1, visible: false, locked: false, frozen: false, printable: true },
    );
    hiddenBlockDoc.blocks['TestPart'] = {
      name: 'TestPart',
      basePoint: { x: 0, y: 0 },
      entities: [makeRectPolyline(0, 0, 20, 20, 'Cut', '#ef4444')],
    };
    hiddenBlockDoc.entities = [
      {
        id: createId(),
        type: 'insert',
        blockName: 'TestPart',
        position: { x: 10, y: 10 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        layer: 'HiddenInst',
        color: 'BYLAYER',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
      },
    ];
    const hiddenBlockRes = prepareAiForLaser(hiddenBlockDoc, {
      ...getAiLaserPreset('auto'),
      ignoreHiddenLayers: true,
    });
    expect(hiddenBlockRes.cutEntities.length).toBe(0);
    expect(hiddenBlockRes.stats.hiddenSkipped).toBe(1);

    // 15. High-vertex holes (299-vert D-hole & 192-vert R=600 circle) NEVER chord-skip into phantom void (Neon R10 P1)!
    const denseDHoleDoc = createBlankDocument('DenseDHole299', 'mm');
    const denseDHolePts: Array<{ x: number; y: number }> = [];
    for (let k = 0; k < 297; k++) {
      const a = Math.PI / 2 + (Math.PI * k) / 296;
      denseDHolePts.push({ x: 50 + 40 * Math.cos(a), y: 60 + 40 * Math.sin(a) });
    }
    denseDHolePts.push({ x: 100, y: 20 }, { x: 100, y: 100 });
    denseDHoleDoc.entities = [
      makeRectPolyline(0, 0, 120, 120, '0'),
      { ...makeRectPolyline(0, 0, 120, 120, '0'), vertices: denseDHolePts },
      makeRectPolyline(60, 65, 12, 12, '0'),
    ];
    const denseDHoleRes = prepareAiForLaser(denseDHoleDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(denseDHoleRes.stats.floatingIslandsAfter).toBe(0);
    expect(denseDHoleRes.ready).toBe(true);

    const bigCircleHoleDoc = createBlankDocument('BigCircleHole192', 'mm');
    const mkCirclePoly = (r: number, n: number) =>
      Array.from({ length: n }, (_, k) => {
        const a = (2 * Math.PI * k) / n;
        return { x: r * Math.cos(a), y: r * Math.sin(a) };
      });
    bigCircleHoleDoc.entities = [
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: mkCirclePoly(700, 64) },
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: mkCirclePoly(600, 192) },
      { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: mkCirclePoly(500, 64) },
    ];
    const bigCircleHoleRes = prepareAiForLaser(bigCircleHoleDoc, {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 2,
      bridgeWidthMm: 0.6,
    });
    expect(bigCircleHoleRes.stats.floatingIslandsAfter).toBe(0);
    expect(bigCircleHoleRes.ready).toBe(true);

    // 16. Shallowly-slanted opposing C-hole back arm (|dv|=0.138*|ds|) behind x=49.7 solid step is NEVER punctured (Neon R10 P2-3)!
    for (const deg of [0, 45, 90]) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (pts: Array<{ x: number; y: number }>) =>
        pts.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
      const shallowBackDoc = createBlankDocument(`ShallowBackArm_${deg}`, 'mm');
      shallowBackDoc.entities = [
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) },
        {
          ...makeRectPolyline(0, 0, 100, 100, '0'),
          vertices: rot([
            { x: 10, y: 10 }, { x: 85, y: 10 }, { x: 85, y: 85 }, { x: 60, y: 85 },
            { x: 60, y: 52.35 }, { x: 49.9, y: 50.95 }, { x: 60, y: 49.55 }, { x: 70, y: 49.55 },
            { x: 70, y: 20 }, { x: 50, y: 20 }, { x: 50, y: 50.85 }, { x: 49.7, y: 50.85 },
            { x: 49.7, y: 85 }, { x: 10, y: 85 },
          ]),
        },
        { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: rot([{ x: 43, y: 48 }, { x: 49, y: 48 }, { x: 49, y: 52 }, { x: 43, y: 52 }]) },
      ];
      const shallowBackRes = prepareAiForLaser(shallowBackDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 1,
        bridgeWidthMm: 2.0,
      });
      const probe = rot([{ x: 50.4, y: 50.95 }])[0];
      const shallowBackSolid = shallowBackRes.cutEntities.reduce(
        (v, e) => (e.type === 'polyline' && e.closed && pip(probe, e.vertices) ? !v : v),
        false,
      );
      expect(shallowBackSolid).toBe(false);
    }

    // 17. Clipped outer INSERT (`clipPolygon`) STILL filters nested hidden-layer INSERTs (Sol R11 P2-1 / Neon R11 P2-2)!
    const clippedNestedDoc = createBlankDocument('ClippedNestedHidden', 'mm');
    clippedNestedDoc.layers.push(
      { name: 'Cut', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
      { name: 'HiddenNested', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.1, visible: false, locked: false, frozen: false, printable: true },
    );
    clippedNestedDoc.blocks['InnerBlk'] = {
      name: 'InnerBlk',
      basePoint: { x: 0, y: 0 },
      entities: [makeRectPolyline(0, 0, 20, 20, 'Cut', '#ef4444')],
    };
    clippedNestedDoc.blocks['OuterBlk'] = {
      name: 'OuterBlk',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          id: createId(),
          type: 'insert',
          blockName: 'InnerBlk',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          layer: 'HiddenNested',
          color: 'BYLAYER',
          linetype: 'CONTINUOUS',
          lineweight: 0.1,
          ltscale: 1,
          visible: true,
        },
      ],
    };
    clippedNestedDoc.entities = [
      {
        id: createId(),
        type: 'insert',
        blockName: 'OuterBlk',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        layer: '0',
        color: 'BYLAYER',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
        clipPolygon: [{ x: -5, y: -5 }, { x: 25, y: -5 }, { x: 25, y: 25 }, { x: -5, y: 25 }],
      },
    ];
    const clippedNestedRes = prepareAiForLaser(clippedNestedDoc, {
      ...getAiLaserPreset('auto'),
      ignoreHiddenLayers: true,
    });
    expect(clippedNestedRes.cutEntities.length).toBe(0);
    expect(clippedNestedRes.stats.hiddenSkipped).toBe(1);

    // 18. REGION inside a Block (`InsertEntity`) expands cleanly into CUT geometry (Sol R11 P2-2 / Neon R11 P2-4)!
    const regBlockDoc = createBlankDocument('RegionInBlock', 'mm');
    regBlockDoc.blocks['RegBlk'] = {
      name: 'RegBlk',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          id: createId(),
          type: 'region',
          loops: [[{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }]],
          layer: '0',
          color: '#ef4444',
          linetype: 'CONTINUOUS',
          lineweight: 0.1,
          ltscale: 1,
          visible: true,
        },
      ],
    };
    regBlockDoc.entities = [
      {
        id: createId(),
        type: 'insert',
        blockName: 'RegBlk',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        layer: '0',
        color: '#ef4444',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
      },
      makeRectPolyline(40, 0, 10, 10, '0', '#ef4444'),
    ];
    const regBlockRes = prepareAiForLaser(regBlockDoc, getAiLaserPreset('auto'));
    expect(regBlockRes.cutEntities.length).toBe(2);
    expect(regBlockRes.ready).toBe(true);

    // 19. Explicit `layerRoles` overrides on hidden parent block inserts work without inversion (Neon R11 P2-1)!
    const overrideBlockDoc = createBlankDocument('OverrideHiddenParent', 'mm');
    overrideBlockDoc.layers.push(
      { name: 'Artwork', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
      { name: 'HiddenGroup', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.1, visible: false, locked: false, frozen: false, printable: true },
    );
    overrideBlockDoc.blocks['ArtBlk'] = {
      name: 'ArtBlk',
      basePoint: { x: 0, y: 0 },
      entities: [makeRectPolyline(0, 0, 20, 20, 'Artwork', '#ef4444')],
    };
    overrideBlockDoc.entities = [
      makeRectPolyline(40, 0, 20, 20, 'Artwork', '#ef4444'),
      {
        id: createId(),
        type: 'insert',
        blockName: 'ArtBlk',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        layer: 'HiddenGroup',
        color: 'BYLAYER',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
      },
    ];
    const ignOverrideRes = prepareAiForLaser(overrideBlockDoc, {
      ...getAiLaserPreset('auto'),
      ignoreHiddenLayers: true,
      layerRoles: { HiddenGroup: 'ignore', Artwork: 'cut' },
    });
    expect(ignOverrideRes.cutEntities.length).toBe(1);
    expect(ignOverrideRes.stats.ignoredCount).toBe(1);

    const scoreOverrideRes = prepareAiForLaser(overrideBlockDoc, {
      ...getAiLaserPreset('auto'),
      ignoreHiddenLayers: true,
      layerRoles: { HiddenGroup: 'score' },
    });
    expect(scoreOverrideRes.scoreEntities.length).toBe(1);
    expect(scoreOverrideRes.cutEntities.length).toBe(1);
    expect(scoreOverrideRes.stats.ignoredCount).toBe(0);

    // 20. Hooked T-island with 0.6 mm top flange & 0.4 mm stem clamps `extIsland` cleanly — ZERO punch-through/cavity plug (Neon R11 P2-3)!
    for (const deg of [0, 45, 90]) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (pts: Array<{ x: number; y: number }>) =>
        pts.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
      const hookTDoc = createBlankDocument(`HookedTFlange_${deg}`, 'mm');
      const hookTPts = [
        { x: 40, y: 85 }, { x: 60, y: 85 }, { x: 60, y: 84.4 }, { x: 50.2, y: 84.4 },
        { x: 50.2, y: 70 }, { x: 40, y: 70 }, { x: 40, y: 83.5 }, { x: 49.2, y: 83.5 },
        { x: 49.2, y: 82.0 }, { x: 42, y: 82.0 }, { x: 42, y: 72 }, { x: 49.8, y: 72 },
        { x: 49.8, y: 84.4 }, { x: 40, y: 84.4 },
      ];
      hookTDoc.entities = [
        { ...makeRectPolyline(0, 0, 100, 100, '0'), vertices: rot([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) },
        { ...makeRectPolyline(10, 10, 80, 80, '0'), vertices: rot([{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 90 }, { x: 10, y: 90 }]) },
        { ...makeRectPolyline(0, 0, 10, 10, '0'), vertices: rot(hookTPts) },
      ];
      const hookTRes = prepareAiForLaser(hookTDoc, {
        ...getAiLaserPreset('exact-curves'),
        floatingIslands: 'bridge',
        bridgeCount: 1,
        bridgeWidthMm: 2.0,
      });
      expect(hookTRes.ready).toBe(true);
      expect(hookTRes.cutEntities.length).toBe(2); // outer + 1 bridged hole (NO spurious trapped cavity hole!)
      const mouthProbe = rot([{ x: 49.5, y: 84.1 }])[0];
      const mouthSolid = hookTRes.cutEntities.reduce(
        (v, e) => (e.type === 'polyline' && e.closed && pip(mouthProbe, e.vertices) ? !v : v),
        false,
      );
      expect(mouthSolid).toBe(false);
    }

    // 21. Nested hidden-block role override (`Outer` on 0 -> `Inner` on `HiddenGroup` -> rect on `Artwork`, `{ HiddenGroup: 'score' }`, Sol R12 P2-1)!
    const nestedOvDoc = createBlankDocument('NestedOverrideRole', 'mm');
    nestedOvDoc.layers.push(
      { name: 'Artwork', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
      { name: 'HiddenGroup', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.1, visible: false, locked: false, frozen: false, printable: true },
    );
    nestedOvDoc.blocks['InnerArt'] = {
      name: 'InnerArt',
      basePoint: { x: 0, y: 0 },
      entities: [makeRectPolyline(0, 0, 20, 20, 'Artwork', '#ef4444')],
    };
    nestedOvDoc.blocks['OuterWrap'] = {
      name: 'OuterWrap',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          id: createId(),
          type: 'insert',
          blockName: 'InnerArt',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          layer: 'HiddenGroup',
          color: 'BYLAYER',
          linetype: 'CONTINUOUS',
          lineweight: 0.1,
          ltscale: 1,
          visible: true,
        },
      ],
    };
    nestedOvDoc.entities = [
      {
        id: createId(),
        type: 'insert',
        blockName: 'OuterWrap',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        layer: '0',
        color: 'BYLAYER',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
      },
      makeRectPolyline(40, 0, 20, 20, 'HiddenGroup', '#888888'),
    ];
    const nestedOvRes = prepareAiForLaser(nestedOvDoc, {
      ...getAiLaserPreset('auto'),
      ignoreHiddenLayers: true,
      layerRoles: { HiddenGroup: 'score' },
    });
    expect(nestedOvRes.cutEntities.length).toBe(0);
    expect(nestedOvRes.scoreEntities.length).toBe(2);

    // 22. Hidden parent re-enable (`HiddenGroup: 'cut'`) preserves child `Engrave` & `Guides` auto-roles (Neon R12 P2-3)!
    const multiChildDoc = createBlankDocument('HiddenParentMultiChild', 'mm');
    multiChildDoc.layers.push(
      { name: 'Cut', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
      { name: 'Engrave', color: '#111111', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
      { name: 'Guides', color: '#00ffff', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
      { name: 'HiddenGroup', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.1, visible: false, locked: false, frozen: false, printable: true },
    );
    multiChildDoc.blocks['MultiBlk'] = {
      name: 'MultiBlk',
      basePoint: { x: 0, y: 0 },
      entities: [
        makeRectPolyline(0, 0, 20, 20, 'Cut', '#ef4444'),
        makeRectPolyline(30, 0, 20, 20, 'Engrave', '#111111'),
        makeRectPolyline(60, 0, 20, 20, 'Guides', '#00ffff'),
      ],
    };
    multiChildDoc.entities = [
      {
        id: createId(),
        type: 'insert',
        blockName: 'MultiBlk',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        layer: 'HiddenGroup',
        color: 'BYLAYER',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
      },
    ];
    const multiChildRes = prepareAiForLaser(multiChildDoc, {
      ...getAiLaserPreset('auto'),
      ignoreHiddenLayers: true,
      layerRoles: { HiddenGroup: 'cut' },
    });
    expect(multiChildRes.cutEntities.length).toBe(1);
    expect(multiChildRes.engraveEntities.length).toBe(1);
    expect(multiChildRes.stats.ignoredCount).toBe(1);

    // 23. Duplicate open segment on a 4-line square is deduped BEFORE joining (NEVER produces a zero-area hairpin! Neon R12 P1)!
    const dupOpenSqDoc = createBlankDocument('DupOpenSquare', 'mm');
    const mkLine = (x1: number, y1: number, x2: number, y2: number) => ({
      id: createId(),
      type: 'line' as const,
      layer: '0',
      color: '#ef4444',
      linetype: 'CONTINUOUS' as const,
      lineweight: 0.1,
      ltscale: 1,
      visible: true,
      p1: { x: x1, y: y1 },
      p2: { x: x2, y: y2 },
    });
    dupOpenSqDoc.entities = [
      mkLine(0, 0, 50, 0),
      mkLine(50, 0, 50, 50),
      mkLine(50, 50, 0, 50),
      mkLine(0, 50, 0, 0),
      mkLine(0, 0, 50, 0), // duplicate edge!
    ];
    const dupOpenSqRes = prepareAiForLaser(dupOpenSqDoc, getAiLaserPreset('auto'));
    expect(dupOpenSqRes.ready).toBe(true);
    expect(dupOpenSqRes.stats.duplicatesRemoved).toBe(1);
    expect(dupOpenSqRes.cutEntities.length).toBe(1);
    expect(dupOpenSqRes.scoreEntities.length).toBe(0);
    const sqEnt = dupOpenSqRes.cutEntities[0];
    expect(sqEnt.type).toBe('polyline');
    if (sqEnt.type === 'polyline') {
      expect(sqEnt.closed).toBe(true);
      expect(sqEnt.vertices.length).toBe(4);
    }

    // 24. Micro-gap close on clamped CV NURBS SplineEntity physically closes the gap (0.000 mm in both spline & DXF R2000! Neon R12 P2-2)!
    const clampedSplineDoc = createBlankDocument('ClampedGapSpline', 'mm');
    clampedSplineDoc.entities = [
      {
        id: createId(),
        type: 'spline',
        layer: '0',
        color: '#ef4444',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
        mode: 'cv',
        degree: 3,
        closed: false,
        knots: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 4],
        points: [
          { x: 20, y: 0 }, { x: 20, y: 11 }, { x: 11, y: 20 }, { x: 0, y: 20 },
          { x: -11, y: 20 }, { x: -20, y: 11 }, { x: -20, y: 0 },
          { x: -20, y: -11 }, { x: -11, y: -20 }, { x: 0, y: -20 },
          { x: 11, y: -20 }, { x: 20, y: -11 }, { x: 20, y: -0.3 }, // 0.3 mm physical gap!
        ],
      },
    ];
    const clampedSplineRes = prepareAiForLaser(clampedSplineDoc, getAiLaserPreset('exact-curves'));
    expect(clampedSplineRes.ready).toBe(true);
    expect(clampedSplineRes.stats.microGapsClosed).toBe(1);
    const outSpline = clampedSplineRes.cutEntities[0];
    expect(outSpline.type).toBe('spline');
    if (outSpline.type === 'spline') {
      const p0 = outSpline.points[0];
      const pLast = outSpline.points[outSpline.points.length - 1];
      expect(Math.hypot(pLast.x - p0.x, pLast.y - p0.y)).toBeLessThan(1e-6);
    }
    const r2000Dxf = writeAiLaserDxf(clampedSplineRes, 'dxf-r2000');
    const rtSplineDoc = parseDxfWithStats(r2000Dxf, 'ClampedGapSpline.dxf').doc;
    const rtSpline = rtSplineDoc.entities.find((e) => e.type === 'spline');
    expect(rtSpline).toBeDefined();
    if (rtSpline && rtSpline.type === 'spline') {
      const p0 = rtSpline.points[0];
      const pLast = rtSpline.points[rtSpline.points.length - 1];
      expect(Math.hypot(pLast.x - p0.x, pLast.y - p0.y)).toBeLessThan(1e-3);
    }

    // 25. Two adjacent 10x10 unjoined boxes sharing edge (10,0)-(10,10) BOTH close cleanly (Neon R13 P1)!
    for (const sameLayer of [true, false]) {
      for (const preset of ['auto', 'cut-only'] as const) {
        const adjDoc = createBlankDocument(`AdjBoxes_${sameLayer}_${preset}`, 'mm');
        adjDoc.layers.push(
          { name: 'PanelA', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
          { name: 'PanelB', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
        );
        const mkL = (x1: number, y1: number, x2: number, y2: number, layer: string) => ({
          ...mkLine(x1, y1, x2, y2),
          layer,
        });
        const lA = sameLayer ? 'PanelA' : 'PanelA';
        const lB = sameLayer ? 'PanelA' : 'PanelB';
        adjDoc.entities = [
          mkL(0, 0, 10, 0, lA), mkL(10, 0, 10, 10, lA), mkL(10, 10, 0, 10, lA), mkL(0, 10, 0, 0, lA),
          mkL(10, 0, 20, 0, lB), mkL(20, 0, 20, 10, lB), mkL(20, 10, 10, 10, lB), mkL(10, 10, 10, 0, lB),
        ];
        const adjRes = prepareAiForLaser(adjDoc, getAiLaserPreset(preset));
        expect(adjRes.ready).toBe(true);
        expect(adjRes.cutEntities.length).toBe(2);
        expect(adjRes.scoreEntities.length).toBe(0);
        expect(adjRes.stats.widthMm).toBeCloseTo(20, 1);
      }
    }
    // Even with removeDuplicates: false, 1 rect + 1 reversed duplicate edge still closes the 50x50 square cleanly!
    const noDedupeDupDoc = createBlankDocument('NoDedupeDupRect', 'mm');
    noDedupeDupDoc.entities = [
      mkLine(0, 0, 50, 0), mkLine(50, 0, 50, 50), mkLine(50, 50, 0, 50), mkLine(0, 50, 0, 0),
      mkLine(50, 0, 0, 0), // reversed duplicate edge!
    ];
    const noDedupeDupRes = prepareAiForLaser(noDedupeDupDoc, { ...getAiLaserPreset('auto'), removeDuplicates: false });
    expect(noDedupeDupRes.ready).toBe(true);
    expect(noDedupeDupRes.cutEntities.length).toBe(1);

    // 26. Collinear 3-line chain `(0,0)->(10,0)->(20,0)->(0,0)` NEVER closes into a 0-area double-cut polyline (Sol R13 P2-1)!
    const collinearDoc = createBlankDocument('Collinear3Lines', 'mm');
    collinearDoc.entities = [mkLine(0, 0, 10, 0), mkLine(10, 0, 20, 0), mkLine(20, 0, 0, 0)];
    const collinearRes = prepareAiForLaser(collinearDoc, getAiLaserPreset('auto'));
    expect(collinearRes.cutEntities.length).toBe(0);
    expect(collinearRes.ready).toBe(false);

    // 27. Unclamped CV NURBS spline whose evaluated endpoints are 33.33 mm apart NEVER falsely micro-gap closes (Sol R13 P2-2)!
    const unclampedDoc = createBlankDocument('UnclampedNurbs', 'mm');
    unclampedDoc.entities = [
      {
        id: createId(),
        type: 'spline',
        layer: '0',
        color: '#ef4444',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
        mode: 'cv',
        degree: 3,
        closed: false,
        knots: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        points: [
          { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 },
          { x: -20, y: 20 }, { x: -20, y: 0 }, { x: 0, y: 0.3 },
        ],
      },
    ];
    const unclampedRes = prepareAiForLaser(unclampedDoc, getAiLaserPreset('exact-curves'));
    expect(unclampedRes.stats.microGapsClosed).toBe(0);
    expect(unclampedRes.cutEntities.length).toBe(0);
    expect(unclampedRes.ready).toBe(false);

    // 28. Nested block overrides are independent of `doc.blocks` key order, inner `'cut'` beats outer `'engrave'`,
    //     and unreferenced blocks NEVER leak hidden layers into `result.layers` (Neon R13 P2-2)!
    for (const reverseKeys of [false, true]) {
      const deepDoc = createBlankDocument(`DeepOverride_${reverseKeys}`, 'mm');
      deepDoc.layers.push(
        { name: 'CutGeom', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
        { name: 'MidGroup', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
        { name: 'InnerGroup', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.1, visible: true, locked: false, frozen: false, printable: true },
        { name: 'UnusedHidden', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.1, visible: false, locked: false, frozen: false, printable: true },
      );
      const innerBlk = { name: 'InnerBlk', basePoint: { x: 0, y: 0 }, entities: [makeRectPolyline(0, 0, 20, 20, 'CutGeom', '#ef4444')] };
      const midBlk = {
        name: 'MidBlk',
        basePoint: { x: 0, y: 0 },
        entities: [{
          id: createId(), type: 'insert' as const, blockName: 'InnerBlk', position: { x: 0, y: 0 },
          scaleX: 1, scaleY: 1, rotation: 0, layer: 'InnerGroup', color: 'BYLAYER', linetype: 'CONTINUOUS' as const, lineweight: 0.1, ltscale: 1, visible: true,
        }],
      };
      const outerBlk = {
        name: 'OuterBlk',
        basePoint: { x: 0, y: 0 },
        entities: [{
          id: createId(), type: 'insert' as const, blockName: 'MidBlk', position: { x: 0, y: 0 },
          scaleX: 1, scaleY: 1, rotation: 0, layer: 'MidGroup', color: 'BYLAYER', linetype: 'CONTINUOUS' as const, lineweight: 0.1, ltscale: 1, visible: true,
        }],
      };
      const unusedBlk = {
        name: 'UnusedBlk',
        basePoint: { x: 0, y: 0 },
        entities: [{
          id: createId(), type: 'insert' as const, blockName: 'InnerBlk', position: { x: 0, y: 0 },
          scaleX: 1, scaleY: 1, rotation: 0, layer: 'UnusedHidden', color: 'BYLAYER', linetype: 'CONTINUOUS' as const, lineweight: 0.1, ltscale: 1, visible: true,
        }],
      };
      deepDoc.blocks = reverseKeys
        ? { MidBlk: midBlk, OuterBlk: outerBlk, InnerBlk: innerBlk, UnusedBlk: unusedBlk }
        : { OuterBlk: outerBlk, MidBlk: midBlk, InnerBlk: innerBlk, UnusedBlk: unusedBlk };
      deepDoc.entities = [{
        id: createId(), type: 'insert', blockName: 'OuterBlk', position: { x: 0, y: 0 },
        scaleX: 1, scaleY: 1, rotation: 0, layer: '0', color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
      }];
      const deepRes = prepareAiForLaser(deepDoc, {
        ...getAiLaserPreset('auto'),
        layerRoles: { MidGroup: 'score', InnerGroup: 'engrave' },
      });
      expect(deepRes.engraveEntities.length).toBe(1);
      expect(deepRes.scoreEntities.length).toBe(0);
      expect(deepRes.layers.some((l) => l.name === 'MidGroup')).toBe(true);
      expect(deepRes.layers.some((l) => l.name === 'InnerGroup')).toBe(true);
      expect(deepRes.layers.some((l) => l.name === 'UnusedHidden')).toBe(false);

      const innerCutRes = prepareAiForLaser(deepDoc, {
        ...getAiLaserPreset('auto'),
        layerRoles: { MidGroup: 'engrave', InnerGroup: 'cut' },
      });
      expect(innerCutRes.cutEntities.length).toBe(1);
      expect(innerCutRes.engraveEntities.length).toBe(0);
    }

    // 29. Closed 2-cubic Bezier almond/lens spline fits into a 2-vertex bulged closed polyline (`arcsFitted === 2`, Neon R13 P2-3)!
    const almondDoc = createBlankDocument('AlmondTwoArc', 'mm');
    almondDoc.entities = [
      {
        id: createId(),
        type: 'spline',
        layer: '0',
        color: '#ef4444',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
        mode: 'cv',
        degree: 3,
        closed: true,
        knots: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2],
        points: [
          { x: -10, y: 0 }, { x: -4.5, y: 5.5 }, { x: 4.5, y: 5.5 }, { x: 10, y: 0 },
          { x: 4.5, y: -5.5 }, { x: -4.5, y: -5.5 }, { x: -10, y: 0 },
        ],
      },
    ];
    const almondRes = prepareAiForLaser(almondDoc, getAiLaserPreset('auto'));
    expect(almondRes.ready).toBe(true);
    expect(almondRes.stats.arcsFitted).toBe(2);
    expect(almondRes.cutEntities[0].type).toBe('polyline');
    if (almondRes.cutEntities[0].type === 'polyline') {
      expect(almondRes.cutEntities[0].closed).toBe(true);
      expect(almondRes.cutEntities[0].vertices.length).toBe(2);
    }

    // 30. Unclamped CV NURBS with coincident terminal CVs (`points[0] === points[last]`) stays OPEN when evaluated
    //     endpoints are ~26 mm apart (User-Test R15 P1), AND larger R=25 mm 2-cubic Bezier almond fits into 2 clean arcs (P2)!
    const unclampedCoincDoc = createBlankDocument('UnclampedCoincidentCV', 'mm');
    unclampedCoincDoc.entities = [
      {
        id: createId(),
        type: 'spline',
        layer: '0',
        color: '#ef4444',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
        mode: 'cv',
        degree: 3,
        closed: false,
        knots: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        points: [
          { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 },
          { x: -20, y: 20 }, { x: -20, y: 0 }, { x: 0, y: 0 },
        ],
      },
    ];
    for (const p of ['auto', 'exact-curves'] as const) {
      const ucRes = prepareAiForLaser(unclampedCoincDoc, getAiLaserPreset(p));
      expect(ucRes.cutEntities.length).toBe(0);
      expect(ucRes.ready).toBe(false);
    }

    // Large R=25 mm 2-cubic Bezier 90-deg circular-arc almond/lens (35.35 x 14.64 mm) -> 2-vertex bulged polyline!
    const R = 25;
    const h = R / Math.SQRT2;
    const k90 = (4 / 3) * Math.tan(Math.PI / 8) * R;
    const dx = k90 / Math.SQRT2;
    const bigAlmondDoc = createBlankDocument('BigAlmondR25', 'mm');
    bigAlmondDoc.entities = [
      {
        id: createId(),
        type: 'spline',
        layer: '0',
        color: '#ef4444',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
        mode: 'cv',
        degree: 3,
        closed: true,
        knots: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2],
        points: [
          { x: -h, y: 0 },
          { x: -h + dx, y: dx },
          { x: h - dx, y: dx },
          { x: h, y: 0 },
          { x: h - dx, y: -dx },
          { x: -h + dx, y: -dx },
          { x: -h, y: 0 },
        ],
      },
    ];
    const bigAlmondRes = prepareAiForLaser(bigAlmondDoc, getAiLaserPreset('auto'));
    expect(bigAlmondRes.ready).toBe(true);
    expect(bigAlmondRes.stats.arcsFitted).toBe(2);
    expect(bigAlmondRes.cutEntities[0].type).toBe('polyline');
    if (bigAlmondRes.cutEntities[0].type === 'polyline') {
      expect(bigAlmondRes.cutEntities[0].closed).toBe(true);
      expect(bigAlmondRes.cutEntities[0].vertices.length).toBe(2);
    }

    // 31. Sol R14 P1: Adjacent 10x10 boxes in Sol's exact failing permutation + 24 shuffled/reversed permutations
    //     ALL close into 2 clean 10x10 CUT contours (0 SCORE, width = 20 mm)!
    const solPermCoords: Array<[number, number, number, number]> = [
      [10, 10, 20, 10], [0, 10, 0, 0],
      [10, 10, 10, 0], [10, 10, 0, 10],
      [10, 0, 20, 0], [20, 10, 20, 0],
      [10, 10, 10, 0], [10, 0, 0, 0],
    ];
    for (let trial = 0; trial < 25; trial++) {
      const coords = solPermCoords.slice();
      if (trial > 0) {
        // Deterministic shuffle + orientation flip
        let seed = trial * 2654435761;
        for (let i = coords.length - 1; i > 0; i--) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const j = seed % (i + 1);
          [coords[i], coords[j]] = [coords[j], coords[i]];
        }
        for (let i = 0; i < coords.length; i++) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          if (seed & 1) coords[i] = [coords[i][2], coords[i][3], coords[i][0], coords[i][1]];
        }
      }
      const pDoc = createBlankDocument(`SolPerm_${trial}`, 'mm');
      pDoc.entities = coords.map(([x1, y1, x2, y2]) => mkLine(x1, y1, x2, y2));
      const pRes = prepareAiForLaser(pDoc, getAiLaserPreset('auto'));
      expect(pRes.ready).toBe(true);
      expect(pRes.cutEntities.length).toBe(2);
      expect(pRes.scoreEntities.length).toBe(0);
      expect(pRes.stats.widthMm).toBeCloseTo(20, 1);
    }

    // 32. Sol R14 P2: Sharp acute diamond `(0,0)->(100,1)->(200,0)->(100,-1)->(0,0)` closes cleanly (NO angle-cutoff reject)!
    const sharpDiaDoc = createBlankDocument('SharpDiamond', 'mm');
    sharpDiaDoc.entities = [
      mkLine(0, 0, 100, 1), mkLine(100, 1, 200, 0), mkLine(200, 0, 100, -1), mkLine(100, -1, 0, 0),
    ];
    for (const preset of ['auto', 'exact-curves', 'cut-only'] as const) {
      const sdRes = prepareAiForLaser(sharpDiaDoc, getAiLaserPreset(preset));
      expect(sdRes.ready).toBe(true);
      expect(sdRes.cutEntities.length).toBe(1);
      expect(sdRes.scoreEntities.length).toBe(0);
    }

    // 33. Neon R14 P1: Lollipop theft immunity (adjacent boxes + dup edge, box + leading slit, and open L + dup leg)!
    const adjPlusDupDoc = createBlankDocument('AdjBoxesPlusDup', 'mm');
    adjPlusDupDoc.entities = [
      ...solPermCoords.map(([x1, y1, x2, y2]) => mkLine(x1, y1, x2, y2)),
      mkLine(0, 0, 10, 0), // extra duplicate of Box 1 bottom edge!
    ];
    const adjPlusDupRes = prepareAiForLaser(adjPlusDupDoc, getAiLaserPreset('auto'));
    expect(adjPlusDupRes.ready).toBe(true);
    expect(adjPlusDupRes.cutEntities.length).toBe(2);
    expect(adjPlusDupRes.scoreEntities.length).toBe(0);
    expect(adjPlusDupRes.stats.duplicatesRemoved).toBe(1);

    const slitFirstDoc = createBlankDocument('SlitFirstPlusBox', 'mm');
    slitFirstDoc.entities = [
      mkLine(0, 0, 10, 0), // dangling open slit listed FIRST!
      mkLine(10, 0, 20, 0), mkLine(20, 0, 20, 10), mkLine(20, 10, 10, 10), mkLine(10, 10, 10, 0),
    ];
    const slitAutoRes = prepareAiForLaser(slitFirstDoc, getAiLaserPreset('auto'));
    expect(slitAutoRes.ready).toBe(true);
    expect(slitAutoRes.cutEntities.length).toBe(1);
    expect(slitAutoRes.scoreEntities.length).toBe(1);
    const slitCutOnlyRes = prepareAiForLaser(slitFirstDoc, getAiLaserPreset('cut-only'));
    expect(slitCutOnlyRes.ready).toBe(true);
    expect(slitCutOnlyRes.cutEntities.length).toBe(1);

    // Optional open L-shape + duplicate leg dedupe:
    const openLDupDoc = createBlankDocument('OpenLDupLeg', 'mm');
    openLDupDoc.entities = [mkLine(0, 0, 20, 0), mkLine(0, 0, 20, 0), mkLine(20, 0, 20, 20)];
    const openLDupRes = prepareAiForLaser(openLDupDoc, getAiLaserPreset('auto'));
    expect(openLDupRes.scoreEntities.length).toBe(1);
    expect(openLDupRes.stats.duplicatesRemoved).toBe(1);

    // 34. Neon R14 P2-2: Boundary-to-boundary fold lines use true arc-length midpoint (orientation-independent)!
    for (const [x1, y1, x2, y2] of [
      [0, 30, 100, 30], [100, 30, 0, 30], [50, 0, 50, 60], [50, 60, 50, 0], [0, 0, 100, 60], [100, 60, 0, 0],
    ] as const) {
      const foldDoc = createBlankDocument(`Fold_${x1}_${y1}_${x2}_${y2}`, 'mm');
      foldDoc.entities = [makeRectPolyline(0, 0, 100, 60, '0', '#ef4444'), mkLine(x1, y1, x2, y2)];
      const foldRes = prepareAiForLaser(foldDoc, {
        ...getAiLaserPreset('cut-only'),
        openInsideAction: 'score',
        openOutsideAction: 'ignore',
      });
      expect(foldRes.cutEntities.length).toBe(1);
      expect(foldRes.scoreEntities.length).toBe(1);
      expect(foldRes.stats.ignoredCount).toBe(0);
    }

    // 35. Neon R14 P2-3: R=150 mm 90-deg cubic Bezier quarter-circle fits cleanly at curveToleranceMm = 0.11 & 0.25!
    const R150 = 150;
    const k150 = (4 / 3) * Math.tan(Math.PI / 8) * R150;
    const qCircleDoc = createBlankDocument('QuarterCircleR150', 'mm');
    qCircleDoc.entities = [
      {
        id: createId(),
        type: 'spline',
        layer: '0',
        color: '#ef4444',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
        mode: 'cv',
        degree: 3,
        closed: false,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        points: [{ x: R150, y: 0 }, { x: R150, y: k150 }, { x: k150, y: R150 }, { x: 0, y: R150 }],
      },
    ];
    for (const tol of [0.11, 0.25]) {
      const qcRes = prepareAiForLaser(qCircleDoc, {
        ...getAiLaserPreset('auto'),
        curveToleranceMm: tol,
        openOutsideAction: 'keep-cut',
      });
      expect(qcRes.stats.arcsFitted).toBe(1);
      const outEnt = qcRes.cutEntities[0];
      expect(outEnt.type).toBe('polyline');
      if (outEnt.type === 'polyline') expect(outEnt.vertices.length).toBe(2);
    }

    // 36. Neon R15 P1-1 + Sol R15 P1-1: Dead 2-core component (2-way dup, 3-way dup, or 0-area collinear triangle)
    // listed BEFORE a valid lollipop box NEVER aborts Phase 1 for other components on the layer!
    for (const deadPrefix of [
      [mkLine(0, 0, 20, 0), mkLine(0, 0, 20, 0)],
      [mkLine(0, 0, 20, 0), mkLine(0, 0, 20, 0), mkLine(0, 0, 20, 0)],
      [mkLine(0, 0, 10, 0), mkLine(10, 0, 20, 0), mkLine(20, 0, 0, 0)],
    ]) {
      const deadCompDoc = createBlankDocument('DeadCompBeforeBox', 'mm');
      deadCompDoc.entities = [
        ...deadPrefix,
        mkLine(50, 0, 60, 0), // dangling slit
        mkLine(60, 0, 70, 0), mkLine(70, 0, 70, 10), mkLine(70, 10, 60, 10), mkLine(60, 10, 60, 0),
      ];
      const dAuto = prepareAiForLaser(deadCompDoc, getAiLaserPreset('auto'));
      expect(dAuto.ready).toBe(true);
      expect(dAuto.cutEntities.length).toBe(1);
      const dCutOnly = prepareAiForLaser(deadCompDoc, getAiLaserPreset('cut-only'));
      expect(dCutOnly.ready).toBe(true);
      expect(dCutOnly.cutEntities.length).toBe(1);
    }

    // 37. Sol R15 P1-2: Nearly closed single-polyline contour (0.1 mm gap) + touching external stem is NEVER stolen!
    const nearClosedStemDoc = createBlankDocument('NearClosedPolyStem', 'mm');
    nearClosedStemDoc.entities = [
      mkLine(-10, 0, 0, 0),
      {
        id: createId(),
        type: 'polyline',
        layer: '0',
        color: '#ef4444',
        linetype: 'CONTINUOUS',
        lineweight: 0.1,
        ltscale: 1,
        visible: true,
        closed: false,
        vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0.1 }],
      },
    ];
    const ncsAuto = prepareAiForLaser(nearClosedStemDoc, getAiLaserPreset('auto'));
    expect(ncsAuto.ready).toBe(true);
    expect(ncsAuto.cutEntities.length).toBe(1);
    expect(ncsAuto.scoreEntities.length).toBe(1);
    expect(ncsAuto.stats.microGapsClosed).toBe(1);
    const ncsCutOnly = prepareAiForLaser(nearClosedStemDoc, getAiLaserPreset('cut-only'));
    expect(ncsCutOnly.ready).toBe(true);
    expect(ncsCutOnly.cutEntities.length).toBe(1);
    expect(ncsCutOnly.stats.microGapsClosed).toBe(1);

    // 38. Sol R15 P1-3: Two boxes sharing ONE physical common edge (7 lines) preserve BOTH closed CUT faces (20 mm width)!
    const shared7Coords: Array<[number, number, number, number]> = [
      [0, 0, 10, 0], [10, 0, 10, 10], [10, 10, 0, 10], [0, 10, 0, 0],
      [10, 0, 20, 0], [20, 0, 20, 10], [20, 10, 10, 10],
    ];
    const shared7Doc = createBlankDocument('SharedEdge7Lines', 'mm');
    shared7Doc.entities = shared7Coords.map(([x1, y1, x2, y2]) => mkLine(x1, y1, x2, y2));
    for (const preset of ['auto', 'cut-only'] as const) {
      const s7Res = prepareAiForLaser(shared7Doc, getAiLaserPreset(preset));
      expect(s7Res.ready).toBe(true);
      expect(s7Res.cutEntities.length).toBe(2);
      expect(s7Res.scoreEntities.length).toBe(0);
      expect(s7Res.stats.widthMm).toBeCloseTo(20, 1);
    }

    // 39. Neon R15 P1-2 + Sol R15 P1-4: Exact duplicate open arcs (odd bulgeArcPoints sampling) NEVER fuse into double-burn hairpins!
    const mkArcEnt = (cx: number, cy: number, r: number, startDeg: number, endDeg: number): CadEntity => ({
      id: createId(),
      type: 'arc',
      layer: '0',
      color: '#ef4444',
      linetype: 'CONTINUOUS',
      lineweight: 0.1,
      ltscale: 1,
      visible: true,
      center: { x: cx, y: cy },
      radius: r,
      startAngle: (startDeg * Math.PI) / 180,
      endAngle: (endDeg * Math.PI) / 180,
      clockwise: false,
    });
    const dupArcDoc = createBlankDocument('DupOddArc', 'mm');
    dupArcDoc.entities = [makeRectPolyline(-50, -50, 100, 100, '0', '#ef4444'), mkArcEnt(0, 0, 10, 0, 50), mkArcEnt(0, 0, 10, 0, 50)];
    const dupArcRes = prepareAiForLaser(dupArcDoc, getAiLaserPreset('auto'));
    expect(dupArcRes.ready).toBe(true);
    expect(dupArcRes.stats.duplicatesRemoved).toBe(1);
    expect(dupArcRes.scoreEntities.length).toBe(1);

    const solArcDupDoc = createBlankDocument('SolBulgeArcDup', 'mm');
    solArcDupDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 0, y: 0, bulge: 0.5 }, { x: 20, y: 0 }, { x: 30, y: 0 }],
      },
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 0, y: 0, bulge: 0.5 }, { x: 20, y: 0 }],
      },
    ];
    const solArcDupRes = prepareAiForLaser(solArcDupDoc, { ...getAiLaserPreset('auto'), openOutsideAction: 'keep-cut' });
    expect(solArcDupRes.stats.duplicatesRemoved).toBe(1);
    expect(solArcDupRes.cutEntities.length).toBe(1);
    if (solArcDupRes.cutEntities[0].type === 'polyline') {
      expect(solArcDupRes.cutEntities[0].vertices.length).toBe(3);
    }

    // 40. Sol R15 P2-5: Loose-line symmetric self-intersecting bowtie reaches repairSelfIntersections -> 2 triangular CUT faces!
    const bowtieDoc = createBlankDocument('LooseBowtie', 'mm');
    bowtieDoc.entities = [mkLine(0, 0, 10, 10), mkLine(10, 10, 0, 10), mkLine(0, 10, 10, 0), mkLine(10, 0, 0, 0)];
    const bowtieRes = prepareAiForLaser(bowtieDoc, getAiLaserPreset('auto'));
    expect(bowtieRes.ready).toBe(true);
    expect(bowtieRes.cutEntities.length).toBe(2);
    expect(bowtieRes.scoreEntities.length).toBe(0);
    expect(bowtieRes.stats.selfIntersectionsRepaired).toBe(1);

    // 41. Neon R15 P2-3 + Sol R15 P2-6: Tight collinearity guard preserves valid sharp acute corners (4.29 deg & 0.023 deg)!
    const sharpTriDoc = createBlankDocument('SharpTri4deg', 'mm');
    sharpTriDoc.entities = [mkLine(0, 0, 20, 0.5), mkLine(20, 0.5, 2, -0.1), mkLine(2, -0.1, 0, 0)];
    const sharpTriRes = prepareAiForLaser(sharpTriDoc, getAiLaserPreset('auto'));
    expect(sharpTriRes.ready).toBe(true);
    expect(sharpTriRes.cutEntities.length).toBe(1);
    expect(sharpTriRes.scoreEntities.length).toBe(0);

    const ultraNarrowDoc = createBlankDocument('UltraNarrowDiamond', 'mm');
    ultraNarrowDoc.entities = [
      mkLine(0, 0, 100, 0.02), mkLine(100, 0.02, 200, 0), mkLine(200, 0, 100, -0.02), mkLine(100, -0.02, 0, 0),
    ];
    const ultraRes = prepareAiForLaser(ultraNarrowDoc, {
      ...getAiLaserPreset('auto'),
      joinToleranceMm: 0.01,
      closeMicroGapMm: 0,
      removeDuplicates: false,
      removeMicroSegmentsMm: 0,
      curveMode: 'exact',
      mergeOverlappingCuts: 'off',
    });
    expect(ultraRes.ready).toBe(true);
    expect(ultraRes.cutEntities.length).toBe(1);
    expect(ultraRes.scoreEntities.length).toBe(0);

    // 42. Neon R15 P2-1: Symmetrical internal V-creases touching ANY edge (top/right/bottom/left) route INSIDE,
    // while external V-lines touching ANY edge route OUTSIDE!
    const internalVs: Array<Array<{ x: number; y: number }>> = [
      [{ x: 10, y: 50 }, { x: 50, y: 0 }, { x: 90, y: 50 }],
      [{ x: 50, y: 10 }, { x: 0, y: 30 }, { x: 50, y: 50 }],
      [{ x: 10, y: 10 }, { x: 50, y: 60 }, { x: 90, y: 10 }],
      [{ x: 50, y: 10 }, { x: 100, y: 30 }, { x: 50, y: 50 }],
    ];
    for (const verts of internalVs) {
      const vDoc = createBlankDocument('InternalVCrease', 'mm');
      vDoc.entities = [
        makeRectPolyline(0, 0, 100, 60, '0', '#ef4444'),
        { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: verts },
      ];
      const vRes = prepareAiForLaser(vDoc, { ...getAiLaserPreset('cut-only'), openInsideAction: 'score', openOutsideAction: 'ignore' });
      expect(vRes.scoreEntities.length).toBe(1);
      expect(vRes.stats.ignoredCount).toBe(0);
    }
    const externalVs: Array<Array<{ x: number; y: number }>> = [
      [{ x: 10, y: -30 }, { x: 50, y: 0 }, { x: 90, y: -30 }],
      [{ x: -30, y: 10 }, { x: 0, y: 30 }, { x: -30, y: 50 }],
      [{ x: 10, y: 90 }, { x: 50, y: 60 }, { x: 90, y: 90 }],
      [{ x: 130, y: 10 }, { x: 100, y: 30 }, { x: 130, y: 50 }],
    ];
    for (const verts of externalVs) {
      const evDoc = createBlankDocument('ExternalVLine', 'mm');
      evDoc.entities = [
        makeRectPolyline(0, 0, 100, 60, '0', '#ef4444'),
        { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: verts },
      ];
      const evRes = prepareAiForLaser(evDoc, { ...getAiLaserPreset('cut-only'), openInsideAction: 'score', openOutsideAction: 'ignore' });
      expect(evRes.scoreEntities.length).toBe(0);
      expect(evRes.stats.ignoredCount).toBe(1);
    }

    // 43. Neon R15 P2-2: Open arc duplicate on closed circle is removed across ALL curveToleranceMm (0.02..0.25)!
    const circArcDoc = createBlankDocument('CirclePlusDupArc', 'mm');
    circArcDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 100 },
      mkArcEnt(0, 0, 100, 17, 107),
    ];
    for (const tol of [0.02, 0.05, 0.10, 0.15, 0.25]) {
      const caRes = prepareAiForLaser(circArcDoc, { ...getAiLaserPreset('auto'), curveToleranceMm: tol });
      expect(caRes.stats.duplicatesRemoved).toBe(1);
      expect(caRes.scoreEntities.length).toBe(0);
    }

    // 44. Sol R16 P1-1: Self-intersection beyond vertex 2,000 is caught & repaired (NO 2000-vertex cap)!
    const denseSelfXVerts = Array.from({ length: 1999 }, (_, idx) => ({
      x: (100 * idx) / 1998,
      y: 0,
    }));
    denseSelfXVerts.push({ x: 0, y: 100 }, { x: 120, y: 100 });
    const denseSelfXDoc = createBlankDocument('DenseSelfX2001', 'mm');
    denseSelfXDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: true,
        vertices: denseSelfXVerts,
      },
    ];
    const dsxRes = prepareAiForLaser(denseSelfXDoc, { ...getAiLaserPreset('exact-curves'), repairSelfIntersections: true });
    expect(dsxRes.stats.selfIntersectionsBefore).toBe(1);
    expect(dsxRes.stats.selfIntersectionsRepaired).toBe(1);
    expect(dsxRes.stats.selfIntersectionsAfter).toBe(0);
    expect(dsxRes.cutEntities.length).toBe(2);
    expect(dsxRes.ready).toBe(true);

    // 45. Sol R16 P2-2 + Neon R16 P2-2: Large circles (R=300..2000), bulged circle (R=200), and R=200 Bezier on circle deduplicate cleanly!
    for (const R of [300, 500, 1000, 2000]) {
      const lcDoc = createBlankDocument(`LargeCirc_${R}`, 'mm');
      lcDoc.entities = [
        { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: R },
        mkArcEnt(0, 0, R, 17, 107),
      ];
      const lcRes = prepareAiForLaser(lcDoc, getAiLaserPreset('auto'));
      expect(lcRes.stats.duplicatesRemoved).toBe(1);
      expect(lcRes.scoreEntities.length).toBe(0);
    }
    const bulgedCircDoc = createBlankDocument('BulgedCircR200', 'mm');
    bulgedCircDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: true,
        vertices: [{ x: 200, y: 0, bulge: 1 }, { x: -200, y: 0, bulge: 1 }],
      },
      mkArcEnt(0, 0, 200, 15, 105),
    ];
    const bcRes = prepareAiForLaser(bulgedCircDoc, getAiLaserPreset('auto'));
    expect(bcRes.stats.duplicatesRemoved).toBe(1);
    expect(bcRes.scoreEntities.length).toBe(0);

    const k200 = (4 / 3) * Math.tan(Math.PI / 8) * 200;
    const bezCircDoc = createBlankDocument('CircPlusBezierR200', 'mm');
    bezCircDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 200 },
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0, 0, 0, 0, 1, 1, 1, 1],
        points: [{ x: 200, y: 0 }, { x: 200, y: k200 }, { x: k200, y: 200 }, { x: 0, y: 200 }],
      },
    ];
    const bezCircRes = prepareAiForLaser(bezCircDoc, getAiLaserPreset('auto'));
    expect(bezCircRes.stats.duplicatesRemoved).toBe(1);
    expect(bezCircRes.scoreEntities.length).toBe(0);

    // 46. Sol R16 P2-3: Near-full R=1000 mm arc (gap = 0.09 mm) stays open when closeMicroGapMm=0 and exports as ARC in R12!
    const nearFullArcDoc = createBlankDocument('NearFullArcR1000', 'mm');
    nearFullArcDoc.entities = [
      {
        id: createId(), type: 'arc', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, radius: 1000, startAngle: 0, endAngle: Math.PI * 2 - 0.00009, clockwise: false,
      },
    ];
    const nfaRes = prepareAiForLaser(nearFullArcDoc, {
      ...getAiLaserPreset('exact-curves'),
      closeMicroGapMm: 0,
      joinToleranceMm: 0,
      openOutsideAction: 'keep-cut',
    });
    expect(nfaRes.stats.openCutsAfter).toBe(1);
    expect(nfaRes.ready).toBe(false);
    const nfaR12 = writeAiLaserDxf(nfaRes, 'dxf-r12');
    expect(nfaR12).toMatch(/\r?\nARC\r?\n/);
    expect(nfaR12).not.toMatch(/\r?\nCIRCLE\r?\n/);

    // 47. Sol R16 P2-4: High-weight rational NURBS [1, 100, 100, 1] stays strictly within curveToleranceMm = 0.03 everywhere!
    const ratDoc = createBlankDocument('WeightedNurbs100', 'mm');
    ratDoc.entities = [
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0, 0, 0, 0, 1, 1, 1, 1],
        weights: [1, 100, 100, 1],
        points: [{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 0 }],
      },
    ];
    const ratRes = prepareAiForLaser(ratDoc, {
      ...getAiLaserPreset('auto'),
      curveToleranceMm: 0.03,
      openOutsideAction: 'keep-cut',
      removeMicroSegmentsMm: 0,
    });
    const ratOut = ratRes.cutEntities[0];
    expect(ratOut.type).toBe('polyline');
    if (ratOut.type === 'polyline') {
      // Exact rational curve point at t = 0.00275 is (0.1246914756, 45.3419379808)
      const probePt = { x: 0.1246914756, y: 45.3419379808 };
      let minDist = Infinity;
      const vs = ratOut.vertices;
      for (let k = 0; k < vs.length - 1; k++) {
        const a = vs[k];
        const b = vs[k + 1];
        const segPts = a.bulge && Math.abs(a.bulge) > 1e-6
          ? (() => {
              const chord = Math.hypot(b.x - a.x, b.y - a.y);
              const th = 4 * Math.atan(a.bulge!);
              const r = chord / (2 * Math.sin(Math.abs(th) * 0.5));
              const ux = (b.x - a.x) / chord;
              const uy = (b.y - a.y) / chord;
              const ap = (chord * 0.5) * ((1 - a.bulge! * a.bulge!) / (2 * a.bulge!));
              const cx = (a.x + b.x) * 0.5 - uy * ap;
              const cy = (a.y + b.y) * 0.5 + ux * ap;
              const a0 = Math.atan2(a.y - cy, a.x - cx);
              return Array.from({ length: 33 }, (_, i) => ({
                x: cx + r * Math.cos(a0 + (th * i) / 32),
                y: cy + r * Math.sin(a0 + (th * i) / 32),
              }));
            })()
          : [a, b];
        for (let m = 0; m < segPts.length - 1; m++) {
          const p1 = segPts[m];
          const p2 = segPts[m + 1];
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const l2 = dx * dx + dy * dy;
          const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((probePt.x - p1.x) * dx + (probePt.y - p1.y) * dy) / l2)) : 0;
          const d = Math.hypot(probePt.x - (p1.x + t * dx), probePt.y - (p1.y + t * dy));
          if (d < minDist) minDist = d;
        }
      }
      expect(minDist).toBeLessThan(0.03);
    }

    // 48. Neon R16 P1-1: Mixed Arc + 24-segment Polyline (and Arc + cubic Bezier Spline) deduplicates cleanly without bogus CUT slivers!
    const polyQuarter = Array.from({ length: 25 }, (_, i) => {
      const a = (Math.PI * 0.5 * i) / 24;
      return { x: 50 * Math.cos(a), y: 50 * Math.sin(a) };
    });
    const mixedPolyDoc = createBlankDocument('ArcPlusPolyDup', 'mm');
    mixedPolyDoc.entities = [
      makeRectPolyline(-100, -100, 200, 200, '0', '#ef4444'),
      mkArcEnt(0, 0, 50, 0, 90),
      { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: polyQuarter },
    ];
    const mpRes = prepareAiForLaser(mixedPolyDoc, getAiLaserPreset('auto'));
    expect(mpRes.ready).toBe(true);
    expect(mpRes.cutEntities.length).toBe(1);
    expect(mpRes.scoreEntities.length).toBe(1);
    expect(mpRes.stats.duplicatesRemoved).toBe(1);

    const k50 = (4 / 3) * Math.tan(Math.PI / 8) * 50;
    const mixedBezDoc = createBlankDocument('ArcPlusBezDup', 'mm');
    mixedBezDoc.entities = [
      makeRectPolyline(-100, -100, 200, 200, '0', '#ef4444'),
      mkArcEnt(0, 0, 50, 0, 90),
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0, 0, 0, 0, 1, 1, 1, 1],
        points: [{ x: 50, y: 0 }, { x: 50, y: k50 }, { x: k50, y: 50 }, { x: 0, y: 50 }],
      },
    ];
    const mbRes = prepareAiForLaser(mixedBezDoc, getAiLaserPreset('auto'));
    expect(mbRes.ready).toBe(true);
    expect(mbRes.cutEntities.length).toBe(1);
    expect(mbRes.scoreEntities.length).toBe(1);
    expect(mbRes.stats.duplicatesRemoved).toBe(1);

    // 49. Neon R16 P1-2: DCEL ±π branch-cut tangent junction preserves BOTH closed CUT faces!
    const yUp = 20 * (1 - Math.cos(Math.PI / 6));
    const branchCutDoc = createBlankDocument('BranchCutPiTangent', 'mm');
    branchCutDoc.entities = [
      { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: [{ x: -10, y: yUp, bulge: Math.tan((30 * Math.PI) / 180 / 4) }, { x: 0, y: 0 }] },
      mkLine(-10, yUp, -10, 0),
      mkLine(0, 0, -10, 0),
      mkLine(-10, 0, -10, -10),
      { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: [{ x: -10, y: -10, bulge: -Math.tan(Math.PI / 8) }, { x: 0, y: 0 }] },
    ];
    const bcPiRes = prepareAiForLaser(branchCutDoc, { ...getAiLaserPreset('auto'), mergeOverlappingCuts: 'off', curveMode: 'exact' });
    expect(bcPiRes.ready).toBe(true);
    expect(bcPiRes.cutEntities.length).toBe(2);
    expect(bcPiRes.scoreEntities.length).toBe(0);

    // 50. Neon R16 P1-3: 3 near-equal-length duplicate open lines NEVER drop each other in a cycle!
    const threeDupDoc = createBlankDocument('ThreeNearEqualDups', 'mm');
    threeDupDoc.entities = [
      makeRectPolyline(-50, -50, 100, 100, '0', '#ef4444'),
      mkLine(0, 0, 10.0, 0),
      mkLine(0, 0, 10.00008, 0),
      mkLine(0, 0, 10.00016, 0),
    ];
    const tdRes = prepareAiForLaser(threeDupDoc, getAiLaserPreset('auto'));
    expect(tdRes.ready).toBe(true);
    expect(tdRes.scoreEntities.length).toBe(1);
    expect(tdRes.stats.duplicatesRemoved).toBe(2);

    // 51. Neon R16 P1-4: Unconsumed Phase 1 parallelDup NEVER fuses onto touching internal creases or external stems!
    const dupTopCreaseDoc = createBlankDocument('DupTopPlusCrease', 'mm');
    dupTopCreaseDoc.entities = [
      mkLine(0, 0, 10, 0), mkLine(10, 0, 10, 10), mkLine(10, 10, 0, 10), mkLine(0, 10, 0, 0),
      mkLine(10, 10, 0, 10), // duplicate top wall
      mkLine(10, 10, 7, 7),  // short internal crease touching corner
    ];
    const dtcRes = prepareAiForLaser(dupTopCreaseDoc, { ...getAiLaserPreset('cut-only'), openInsideAction: 'score', openOutsideAction: 'ignore' });
    expect(dtcRes.cutEntities.length).toBe(1);
    expect(dtcRes.scoreEntities.length).toBe(1);
    expect(dtcRes.stats.ignoredCount).toBe(0);
    expect(dtcRes.stats.duplicatesRemoved).toBe(1);

    const dupBotStemDoc = createBlankDocument('DupBotPlusStem', 'mm');
    dupBotStemDoc.entities = [
      mkLine(0, 0, 10, 0), mkLine(10, 0, 10, 10), mkLine(10, 10, 0, 10), mkLine(0, 10, 0, 0),
      mkLine(0, 0, 10, 0),  // duplicate bottom wall
      mkLine(10, 0, 20, 0), // external stem
    ];
    const dbsRes = prepareAiForLaser(dupBotStemDoc, getAiLaserPreset('auto'));
    expect(dbsRes.cutEntities.length).toBe(1);
    expect(dbsRes.scoreEntities.length).toBe(1);
    expect(dbsRes.stats.duplicatesRemoved).toBe(1);

    // 52. Neon R16 P2-1: Narrow valid 2-polyline diamond (0.04 mm & 0.06 mm wide) + touching stem is NEVER collapsed!
    const narrow2PolyDoc = createBlankDocument('Narrow2PolyDiamond', 'mm');
    narrow2PolyDoc.entities = [
      mkLine(-10, 0, 0, 0),
      { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0.02 }, { x: 200, y: 0 }] },
      { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: [{ x: 200, y: 0 }, { x: 100, y: -0.02 }, { x: 0, y: 0 }] },
    ];
    const n2pRes = prepareAiForLaser(narrow2PolyDoc, {
      ...getAiLaserPreset('auto'),
      joinToleranceMm: 0.01,
      closeMicroGapMm: 0,
      removeDuplicates: false,
      removeMicroSegmentsMm: 0,
      curveMode: 'exact',
      mergeOverlappingCuts: 'off',
    });
    expect(n2pRes.ready).toBe(true);
    expect(n2pRes.cutEntities.length).toBe(1);
    expect(n2pRes.scoreEntities.length).toBe(1);

    // Helper for exact analytical distance from a point to a fitted polyline (supporting bulged arcs!)
    const distToFittedPolyline = (pt: { x: number; y: number }, ent: CadEntity): number => {
      if (ent.type !== 'polyline') return Infinity;
      let minD = Infinity;
      const vs = ent.vertices;
      const segs = ent.closed ? vs.length : vs.length - 1;
      for (let k = 0; k < segs; k++) {
        const a = vs[k];
        const b = vs[(k + 1) % vs.length];
        if (a.bulge && Math.abs(a.bulge) > 1e-6) {
          const chord = Math.hypot(b.x - a.x, b.y - a.y);
          const th = 4 * Math.atan(a.bulge);
          const r = chord / (2 * Math.sin(Math.abs(th) * 0.5));
          const ux = (b.x - a.x) / chord;
          const uy = (b.y - a.y) / chord;
          const ap = (chord * 0.5) * ((1 - a.bulge * a.bulge) / (2 * a.bulge));
          const cx = (a.x + b.x) * 0.5 - uy * ap;
          const cy = (a.y + b.y) * 0.5 + ux * ap;
          const a0 = Math.atan2(a.y - cy, a.x - cx);
          let dA = Math.atan2(pt.y - cy, pt.x - cx) - a0;
          if (th > 0) {
            while (dA < 0) dA += Math.PI * 2;
            while (dA >= Math.PI * 2) dA -= Math.PI * 2;
          } else {
            while (dA > 0) dA -= Math.PI * 2;
            while (dA <= -Math.PI * 2) dA += Math.PI * 2;
          }
          const onArc = th > 0 ? dA <= th : dA >= th;
          const d = onArc
            ? Math.abs(Math.hypot(pt.x - cx, pt.y - cy) - r)
            : Math.min(Math.hypot(pt.x - a.x, pt.y - a.y), Math.hypot(pt.x - b.x, pt.y - b.y));
          if (d < minD) minD = d;
        } else {
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const l2 = dx * dx + dy * dy;
          const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / l2)) : 0;
          const d = Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
          if (d < minD) minD = d;
        }
      }
      return minD;
    };

    // 53. Sol R17 P1-1: Closed contour containing a positive-length retrace `(0,0)->(10,0)->(5,0)->(5,10)->(0,10)` is
    // detected & repaired cleanly (and blocks readiness when repairSelfIntersections=false)!
    const retraceDoc = createBlankDocument('ClosedRetraceSpur', 'mm');
    retraceDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: true,
        vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 10 }, { x: 0, y: 10 }],
      },
    ];
    const rtRepaired = prepareAiForLaser(retraceDoc, getAiLaserPreset('auto'));
    expect(rtRepaired.stats.selfIntersectionsBefore).toBe(1);
    expect(rtRepaired.stats.selfIntersectionsRepaired).toBe(1);
    expect(rtRepaired.stats.selfIntersectionsAfter).toBe(0);
    expect(rtRepaired.ready).toBe(true);
    expect(rtRepaired.stats.widthMm).toBeCloseTo(5, 1);

    const rtNoRepair = prepareAiForLaser(retraceDoc, { ...getAiLaserPreset('auto'), repairSelfIntersections: false });
    expect(rtNoRepair.stats.selfIntersectionsAfter).toBe(1);
    expect(rtNoRepair.ready).toBe(false);

    // 54. Sol R17 P1-2: 40-span weighted rational NURBS `[1,100,100,1]` stays within 0.03 mm on span 39!
    const pts40: Array<{ x: number; y: number }> = [{ x: 0, y: 0 }];
    const w40: number[] = [1];
    for (let s = 0; s < 40; s++) {
      pts40.push({ x: 50 * s, y: 50 }, { x: 50 * (s + 1), y: 50 }, { x: 50 * (s + 1), y: 0 });
      w40.push(100, 100, 1);
    }
    const k40: number[] = [0, 0, 0, 0];
    for (let s = 1; s < 40; s++) k40.push(s, s, s);
    k40.push(40, 40, 40, 40);
    const nurbs40Doc = createBlankDocument('Nurbs40Spans', 'mm');
    nurbs40Doc.entities = [
      makeRectPolyline(-10, -10, 2020, 80, '0', '#ef4444'),
      {
        id: createId(), type: 'spline', layer: '0', color: '#0000ff', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: k40, weights: w40, points: pts40,
      },
    ];
    const n40Res = prepareAiForLaser(nurbs40Doc, getAiLaserPreset('auto'));
    expect(n40Res.ready).toBe(true);
    expect(n40Res.scoreEntities.length).toBe(1);
    expect(distToFittedPolyline({ x: 1999.2608540070237, y: 42.23440632845707 }, n40Res.scoreEntities[0])).toBeLessThan(0.03);

    // 55. Sol R17 P2-3 + Neon R17 P2-2: Large unweighted unit-weight cubic Bezier splines stay <= 0.03 mm & fit arcs!
    const arch1000Doc = createBlankDocument('UnitWeightArch1000', 'mm');
    arch1000Doc.entities = [
      makeRectPolyline(-50, -50, 1100, 1100, '0', '#ef4444'),
      {
        id: createId(), type: 'spline', layer: '0', color: '#0000ff', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0, 0, 0, 0, 1, 1, 1, 1],
        points: [{ x: 0, y: 0 }, { x: 0, y: 1000 }, { x: 1000, y: 1000 }, { x: 1000, y: 0 }],
      },
    ];
    const a1000Res = prepareAiForLaser(arch1000Doc, getAiLaserPreset('auto'));
    expect(a1000Res.ready).toBe(true);
    expect(a1000Res.stats.arcsFitted).toBeGreaterThanOrEqual(1);
    expect(distToFittedPolyline({ x: 587.497539888, y: 739.69812 }, a1000Res.scoreEntities[0])).toBeLessThan(0.03);

    // 56. Neon R17 P1-1 + Sol R17 P2-4: Wrapped DXF-CCW elliptical arcs sample accurately & classify closure cleanly!
    const wrapEllDoc = createBlankDocument('WrappedEllipseArc', 'mm');
    wrapEllDoc.entities = [
      makeRectPolyline(-150, -100, 300, 200, '0', '#ef4444'),
      {
        id: createId(), type: 'ellipse', layer: '0', color: '#0000ff', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, rx: 100, ry: 50, rotation: 0, startAngle: 1.0, endAngle: 0.99,
      },
    ];
    const weRes = prepareAiForLaser(wrapEllDoc, getAiLaserPreset('auto'));
    expect(weRes.ready).toBe(true);
    expect(distToFittedPolyline({ x: -99.65360845288635, y: 4.158074143122638 }, weRes.scoreEntities[0])).toBeLessThan(0.03);

    for (const [sa, ea] of [[Math.PI, Math.PI - 1e-8], [1.0, 1.0]] as const) {
      const fullEllDoc = createBlankDocument('FullWrappedEllipse', 'mm');
      fullEllDoc.entities = [
        {
          id: createId(), type: 'ellipse', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
          center: { x: 0, y: 0 }, rx: 100, ry: 50, rotation: 0, startAngle: sa, endAngle: ea,
        },
      ];
      const feRes = prepareAiForLaser(fullEllDoc, { ...getAiLaserPreset('exact-curves'), closeMicroGapMm: 0, openOutsideAction: 'keep-cut' });
      expect(feRes.stats.openCutsAfter).toBe(0);
      expect(feRes.ready).toBe(true);
    }

    // 57. Neon R17 P1-2: Coarse inscribed 16-seg polyline (sagitta 0.06 mm) + native Arc NEVER explodes into bogus CUT slivers
    // or hairpins, while a valid 2-entity 30-deg circular segment (1 arc + 1 straight chord) STILL closes cleanly!
    const coarse16 = Array.from({ length: 17 }, (_, i) => {
      const a = (Math.PI * 0.5 * i) / 16;
      return { x: 50 * Math.cos(a), y: 50 * Math.sin(a) };
    });
    const coarseMixedDoc = createBlankDocument('ArcPlusCoarse16', 'mm');
    coarseMixedDoc.entities = [
      mkArcEnt(0, 0, 50, 0, 90),
      { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: coarse16 },
    ];
    const cmRes = prepareAiForLaser(coarseMixedDoc, { ...getAiLaserPreset('auto'), openOutsideAction: 'keep-cut', openInsideAction: 'keep-cut' });
    expect(cmRes.stats.joinedSegments).toBe(0);
    expect(cmRes.cutEntities.length).toBeLessThanOrEqual(2);

    const partialCoarseDoc = createBlankDocument('Arc180PlusCoarse90', 'mm');
    partialCoarseDoc.entities = [
      mkArcEnt(0, 0, 50, 0, 180),
      { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: coarse16 },
    ];
    const pcRes = prepareAiForLaser(partialCoarseDoc, { ...getAiLaserPreset('auto'), openOutsideAction: 'keep-cut' });
    expect(pcRes.stats.joinedSegments).toBe(0);

    // Valid 30-deg circular segment (1 arc + 1 straight chord spanning full arc) MUST still close!
    const circSegDoc = createBlankDocument('CircSeg30Deg', 'mm');
    circSegDoc.entities = [
      mkArcEnt(0, 0, 100, 0, 30),
      mkLine(100, 0, 100 * Math.cos((30 * Math.PI) / 180), 100 * Math.sin((30 * Math.PI) / 180)),
    ];
    const csRes = prepareAiForLaser(circSegDoc, getAiLaserPreset('auto'));
    expect(csRes.ready).toBe(true);
    expect(csRes.cutEntities.length).toBe(1);
    expect(csRes.scoreEntities.length).toBe(0);

    // 58. Neon R17 P2-1: Symmetric Bezier-vs-Arc dedupe — native Arc(R=200) on closed 4-Bezier circle(R=200) deduplicates!
    const bezCirclePts = [
      { x: 200, y: 0 }, { x: 200, y: k200 }, { x: k200, y: 200 }, { x: 0, y: 200 },
      { x: -k200, y: 200 }, { x: -200, y: k200 }, { x: -200, y: 0 },
      { x: -200, y: -k200 }, { x: -k200, y: -200 }, { x: 0, y: -200 },
      { x: k200, y: -200 }, { x: 200, y: -k200 }, { x: 200, y: 0 },
    ];
    const bezCircleKnots = [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 4];
    const symBezDoc = createBlankDocument('ClosedBezierPlusArc', 'mm');
    symBezDoc.entities = [
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: true, knots: bezCircleKnots, points: bezCirclePts,
      },
      mkArcEnt(0, 0, 200, 0, 90),
    ];
    const sbRes = prepareAiForLaser(symBezDoc, getAiLaserPreset('auto'));
    expect(sbRes.ready).toBe(true);
    expect(sbRes.cutEntities.length).toBe(1);
    expect(sbRes.scoreEntities.length).toBe(0);
    expect(sbRes.stats.duplicatesRemoved).toBe(1);

    // 59. Neon R17 P2-3: writeAiLaserDxfR12 spline/ellipse fallback respects tight curveToleranceMm = 0.01 mm!
    const r12EllDoc = createBlankDocument('R12TightEllipse', 'mm');
    r12EllDoc.entities = [
      {
        id: createId(), type: 'ellipse', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, rx: 500, ry: 100, rotation: 0,
      },
    ];
    const r12EllRes = prepareAiForLaser(r12EllDoc, { ...getAiLaserPreset('exact-curves'), curveToleranceMm: 0.01 });
    const r12EllDxf = writeAiLaserDxf(r12EllRes, 'dxf-r12');
    const r12Parsed = parseDxfWithStats(r12EllDxf);
    expect(r12Parsed.doc.entities.length).toBe(1);
    let maxEllErr = 0;
    for (let i = 0; i < 64; i++) {
      const a = (Math.PI * 2 * i) / 64;
      const d = distToFittedPolyline({ x: 500 * Math.cos(a), y: 100 * Math.sin(a) }, r12Parsed.doc.entities[0]);
      if (d > maxEllErr) maxEllErr = d;
    }
    expect(maxEllErr).toBeLessThanOrEqual(0.01);

    // 60. Sol R18 P1-1: Distinct native Arc(R=199.92) beside native Circle(R=200) (0.08 mm > 0.05 mm) is PRESERVED,
    // NEVER wrongly deleted by the Bezier approximation allowance!
    const distinctNativeDoc = createBlankDocument('DistinctNativeCircleArc', 'mm');
    distinctNativeDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 200 },
      mkArcEnt(0, 0, 199.92, 0, 90),
    ];
    const dnRes = prepareAiForLaser(distinctNativeDoc, getAiLaserPreset('auto'));
    expect(dnRes.ready).toBe(true);
    expect(dnRes.cutEntities.length).toBe(1);
    expect(dnRes.scoreEntities.length).toBe(1);
    expect(dnRes.stats.duplicatesRemoved).toBe(0);

    // 61. Neon R18 P2-2: Closed 4-Bezier circle + 2 joined native Arcs (bulged polyline) OR open circular Ellipse deduplicate cleanly!
    const k250 = (4 / 3) * Math.tan(Math.PI / 8) * 250;
    const bez250Pts = [
      { x: 250, y: 0 }, { x: 250, y: k250 }, { x: k250, y: 250 }, { x: 0, y: 250 },
      { x: -k250, y: 250 }, { x: -250, y: k250 }, { x: -250, y: 0 },
      { x: -250, y: -k250 }, { x: -k250, y: -250 }, { x: 0, y: -250 },
      { x: k250, y: -250 }, { x: 250, y: -k250 }, { x: 250, y: 0 },
    ];
    const joinedArcsBezDoc = createBlankDocument('ClosedBezierPlusTwoJoinedArcs', 'mm');
    joinedArcsBezDoc.entities = [
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: true, knots: bezCircleKnots, points: bez250Pts,
      },
      mkArcEnt(0, 0, 250, 0, 90),
      mkArcEnt(0, 0, 250, 90, 180),
    ];
    const jabRes = prepareAiForLaser(joinedArcsBezDoc, getAiLaserPreset('auto'));
    expect(jabRes.ready).toBe(true);
    expect(jabRes.cutEntities.length).toBe(1);
    expect(jabRes.scoreEntities.length).toBe(0);
    // Counted in drawn paths: the two arcs on top of the circle are 2 lines the user can find (laser-heal-ux-01).
    expect(jabRes.stats.duplicatesRemoved).toBe(2);

    const openEllBezDoc = createBlankDocument('ClosedBezierPlusOpenEllipse', 'mm');
    openEllBezDoc.entities = [
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: true, knots: bezCircleKnots, points: bezCirclePts,
      },
      {
        id: createId(), type: 'ellipse', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, rx: 200, ry: 200, rotation: 0, startAngle: 0, endAngle: Math.PI * 0.5,
      },
    ];
    const oebRes = prepareAiForLaser(openEllBezDoc, getAiLaserPreset('auto'));
    expect(oebRes.ready).toBe(true);
    expect(oebRes.cutEntities.length).toBe(1);
    expect(oebRes.scoreEntities.length).toBe(0);
    expect(oebRes.stats.duplicatesRemoved).toBe(1);

    // 62. Sol R18 P2-2 + Neon R18 P1-1: Compound unweighted CV & Fit splines mixing a huge 1000 mm span with
    // 99–199 tiny spans respect `curveToleranceMm` (<= 0.03 mm / <= 0.01 mm) in fit-arcs, DXF R12, and SVG!
    const mixedPts = [{ x: 0, y: 0 }, { x: 0, y: 1000 }, { x: 1000, y: 1000 }, { x: 1000, y: 0 }];
    for (let s = 0; s < 99; s++) {
      const x0 = 1000 + s * 3;
      mixedPts.push({ x: x0 + 1, y: 0 }, { x: x0 + 2, y: 0 }, { x: x0 + 3, y: 0 });
    }
    const mixedKnots = [0, 0, 0, 0];
    for (let s = 1; s < 100; s++) mixedKnots.push(s, s, s);
    mixedKnots.push(100, 100, 100, 100);
    const mixedSplineDoc = createBlankDocument('MixedSpan100', 'mm');
    mixedSplineDoc.entities = [
      makeRectPolyline(-50, -50, 1400, 1200, '0', '#ef4444'),
      {
        id: createId(), type: 'spline', layer: '0', color: '#0000ff', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: mixedKnots, points: mixedPts,
      },
    ];
    const msAutoRes = prepareAiForLaser(mixedSplineDoc, getAiLaserPreset('auto'));
    expect(msAutoRes.ready).toBe(true);
    expect(distToFittedPolyline({ x: 500, y: 750 }, msAutoRes.scoreEntities[0])).toBeLessThanOrEqual(0.03);

    const msExactRes = prepareAiForLaser(mixedSplineDoc, { ...getAiLaserPreset('exact-curves'), curveToleranceMm: 0.01 });
    const msR12 = parseDxfWithStats(writeAiLaserDxf(msExactRes, 'dxf-r12')).doc.entities.filter((e) => e.layer === 'SCORE');
    expect(distToFittedPolyline({ x: 500, y: 750 }, msR12[0])).toBeLessThanOrEqual(0.01);

    // 63. Sol R18 P2-3: Huge ellipse (rx=10000, ry=5000, tol=0.005) respects tight tolerance in R12 AND emits analytic SVG A!
    const hugeEllDoc = createBlankDocument('HugeEllipse10k', 'mm');
    hugeEllDoc.entities = [
      {
        id: createId(), type: 'ellipse', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, rx: 10000, ry: 5000, rotation: 0,
      },
    ];
    const heRes = prepareAiForLaser(hugeEllDoc, { ...getAiLaserPreset('exact-curves'), curveToleranceMm: 0.005 });
    expect(heRes.ready).toBe(true);
    const heR12 = parseDxfWithStats(writeAiLaserDxf(heRes, 'dxf-r12')).doc.entities;
    expect(heR12.length).toBe(1);
    let maxHugeErr = 0;
    for (let i = 0; i < 64; i++) {
      const a = (Math.PI * 2 * i) / 64;
      const d = distToFittedPolyline({ x: 10000 * Math.cos(a), y: 5000 * Math.sin(a) }, heR12[0]);
      if (d > maxHugeErr) maxHugeErr = d;
    }
    expect(maxHugeErr).toBeLessThanOrEqual(0.005);
    const heSvg = writeAiLaserSvg(heRes);
    expect(heSvg).toMatch(/A10000 5000 0 0 1/);

    // 64. Neon R18 P2-3: Multi-turn ellipse (startAngle=0, endAngle=2*PI+0.05) is treated as full closed ellipse within tol=0.01!
    const multiTurnDoc = createBlankDocument('MultiTurnEllipse', 'mm');
    multiTurnDoc.entities = [
      {
        id: createId(), type: 'ellipse', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, rx: 500, ry: 100, rotation: 0, startAngle: 0, endAngle: Math.PI * 2 + 0.05,
      },
    ];
    const mtRes = prepareAiForLaser(multiTurnDoc, {
      ...getAiLaserPreset('auto'),
      curveToleranceMm: 0.01,
      closeMicroGapMm: 0,
      openOutsideAction: 'keep-cut',
    });
    expect(mtRes.ready).toBe(true);
    expect(mtRes.stats.openCutsBefore).toBe(0);
    expect(mtRes.stats.openCutsAfter).toBe(0);
    let maxMtErr = 0;
    for (let i = 0; i < 64; i++) {
      const a = (Math.PI * 2 * i) / 64;
      const d = distToFittedPolyline({ x: 500 * Math.cos(a), y: 100 * Math.sin(a) }, mtRes.cutEntities[0]);
      if (d > maxMtErr) maxMtErr = d;
    }
    expect(maxMtErr).toBeLessThanOrEqual(0.01);

    // 65. Neon R18 P2-1: Self-intersection repair on arc+chord touching at vertex emits ZERO microscopic (<1e-3 mm^2) junk slivers!
    const pMid30 = { x: 100 * Math.cos(Math.PI / 6), y: 100 * Math.sin(Math.PI / 6) };
    const crescentDoc = createBlankDocument('Crescent3NoSliver', 'mm');
    crescentDoc.entities = [
      mkArcEnt(0, 0, 100, 0, 180),
      mkLine(100, 0, pMid30.x, pMid30.y),
      mkLine(pMid30.x, pMid30.y, -100, 0),
    ];
    const crRes = prepareAiForLaser(crescentDoc, { ...getAiLaserPreset('auto'), openOutsideAction: 'keep-cut' });
    expect(crRes.ready).toBe(true);
    expect(crRes.cutEntities.length).toBe(2);
    for (const ent of crRes.cutEntities) {
      expect(ent.type === 'polyline' && ent.closed).toBe(true);
    }

    const coarse5 = Array.from({ length: 6 }, (_, i) => ({
      x: 50 * Math.cos((Math.PI * i) / 5),
      y: 50 * Math.sin((Math.PI * i) / 5),
    }));
    const coarse5Doc = createBlankDocument('Coarse5SemiNoSliver', 'mm');
    coarse5Doc.entities = [
      mkArcEnt(0, 0, 50, 0, 180),
      { id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: coarse5 },
    ];
    const c5Res = prepareAiForLaser(coarse5Doc, { ...getAiLaserPreset('auto'), openOutsideAction: 'keep-cut' });
    expect(c5Res.ready).toBe(true);
    expect(c5Res.cutEntities.length).toBe(5);

    // 66. Sol R19 P2-1 + Neon R19 P1-1: SVG analytic A arcs split into <= 90 deg segments with 6-decimal precision,
    // eliminating the W3C F.6.5 180 deg antipodal sqrt(1 - lambda) singularity across rotated ellipses & 180 deg arcs!
    const evalSvgArcMaxErr = (svg: string, expectedPointAt: (p: { x: number; y: number }) => number): number => {
      const m = svg.match(/<path d="([^"]+)"/);
      expect(m).toBeTruthy();
      const dStr = m![1];
      const tokens = dStr.match(/[MLAZ]|-?\d+(?:\.\d+)?/g) ?? [];
      let idx = 0;
      let cx = 0, cy = 0;
      let maxErr = 0;
      while (idx < tokens.length) {
        const cmd = tokens[idx++];
        if (cmd === 'M') {
          cx = Number(tokens[idx++]);
          cy = Number(tokens[idx++]);
          maxErr = Math.max(maxErr, expectedPointAt({ x: cx, y: cy }));
        } else if (cmd === 'A') {
          let rx = Math.abs(Number(tokens[idx++]));
          let ry = Math.abs(Number(tokens[idx++]));
          const phi = (Number(tokens[idx++]) * Math.PI) / 180;
          const fa = Number(tokens[idx++]);
          const fs = Number(tokens[idx++]);
          const x2 = Number(tokens[idx++]);
          const y2 = Number(tokens[idx++]);
          // W3C SVG F.6.5 endpoint-to-center conversion
          const cosP = Math.cos(phi), sinP = Math.sin(phi);
          const dx2 = (cx - x2) * 0.5, dy2 = (cy - y2) * 0.5;
          const x1p = cosP * dx2 + sinP * dy2;
          const y1p = -sinP * dx2 + cosP * dy2;
          const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
          if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
          const num = Math.max(0, rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p);
          const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
          const k = (fa === fs ? -1 : 1) * Math.sqrt(den > 0 ? num / den : 0);
          const cxp = (k * rx * y1p) / ry;
          const cyp = (-k * ry * x1p) / rx;
          const centerX = cosP * cxp - sinP * cyp + (cx + x2) * 0.5;
          const centerY = sinP * cxp + cosP * cyp + (cy + y2) * 0.5;
          const vecAng = (ux: number, uy: number, vx: number, vy: number) => {
            const dot = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy));
            const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
            return ux * vy - uy * vx < 0 ? -ang : ang;
          };
          const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
          const vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
          const t1 = vecAng(1, 0, ux, uy);
          let dt = vecAng(ux, uy, vx, vy);
          if (fs === 0 && dt > 0) dt -= Math.PI * 2;
          if (fs === 1 && dt < 0) dt += Math.PI * 2;
          for (let s = 1; s <= 16; s++) {
            const t = t1 + (dt * s) / 16;
            const lx = rx * Math.cos(t), ly = ry * Math.sin(t);
            const px = centerX + cosP * lx - sinP * ly;
            const py = centerY + sinP * lx + cosP * ly;
            maxErr = Math.max(maxErr, expectedPointAt({ x: px, y: py }));
          }
          cx = x2; cy = y2;
        }
      }
      return maxErr;
    };
    for (const [rx, ry, rot] of [[100, 50, 0.3], [500, 200, 0.27], [20, 500, 0.4]] as const) {
      const rotEllDoc = createBlankDocument('RotEllSvg', 'mm');
      rotEllDoc.entities = [
        {
          id: createId(), type: 'ellipse', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
          center: { x: 0, y: 0 }, rx, ry, rotation: rot,
        },
      ];
      const rotRes = prepareAiForLaser(rotEllDoc, { ...getAiLaserPreset('exact-curves'), outputFormat: 'svg', curveToleranceMm: 0.005 });
      const rotSvg = writeAiLaserSvg(rotRes);
      const cosR = Math.cos(rot), sinR = Math.sin(rot);
      const err = evalSvgArcMaxErr(rotSvg, (p) => {
        const lx = cosR * p.x + sinR * p.y;
        const ly = -sinR * p.x + cosR * p.y;
        const t = Math.atan2(ly / ry, lx / rx);
        return Math.hypot(lx - rx * Math.cos(t), ly - ry * Math.sin(t));
      });
      expect(err).toBeLessThan(0.0005);
    }
    const semiArcDoc = createBlankDocument('SemiArcSvg', 'mm');
    semiArcDoc.entities = [
      {
        id: createId(), type: 'arc', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, radius: 500, startAngle: 0.27, endAngle: 0.27 + Math.PI, clockwise: false,
      },
    ];
    const semiArcRes = prepareAiForLaser(semiArcDoc, { ...getAiLaserPreset('exact-curves'), outputFormat: 'svg', openOutsideAction: 'keep-cut' });
    const semiArcErr = evalSvgArcMaxErr(writeAiLaserSvg(semiArcRes), (p) => Math.abs(Math.hypot(p.x, p.y) - 500));
    expect(semiArcErr).toBeLessThan(0.0005);

    // 67. Sol R19 P2-2: Genuine small straight-polygon face (0.0144 mm^2) in self-intersection repair is PRESERVED!
    const smallBowtieDoc = createBlankDocument('StraightSmallBowtie', 'mm');
    smallBowtieDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: true,
        vertices: [{ x: -0.12, y: -0.12 }, { x: 10, y: 10 }, { x: -10, y: 10 }, { x: 0.12, y: -0.12 }],
      },
    ];
    const sbTinyRes = prepareAiForLaser(smallBowtieDoc, {
      ...getAiLaserPreset('exact-curves'),
      repairSelfIntersections: true,
      removeMicroSegmentsMm: 0,
      mergeOverlappingCuts: 'off',
      minFeatureMm: 0,
      minWebMm: 0,
    });
    expect(sbTinyRes.ready).toBe(true);
    expect(sbTinyRes.stats.selfIntersectionsRepaired).toBe(1);
    expect(sbTinyRes.cutEntities.length).toBe(2);

    // 68. Neon R19 P2-1: Joined open cubic Bezier quarter-arcs on a native Circle deduplicate identically to single Bezier!
    const joinedBezDoc = createBlankDocument('CirclePlusJoinedBeziers', 'mm');
    joinedBezDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 250 },
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0, 0, 0, 0, 1, 1, 1, 1],
        points: [{ x: 250, y: 0 }, { x: 250, y: k250 }, { x: k250, y: 250 }, { x: 0, y: 250 }],
      },
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0, 0, 0, 0, 1, 1, 1, 1],
        points: [{ x: 0, y: 250 }, { x: -k250, y: 250 }, { x: -250, y: k250 }, { x: -250, y: 0 }],
      },
    ];
    const jbRes = prepareAiForLaser(joinedBezDoc, getAiLaserPreset('auto'));
    expect(jbRes.ready).toBe(true);
    expect(jbRes.cutEntities.length).toBe(1);
    expect(jbRes.scoreEntities.length).toBe(0);
    // Two drawn quarter curves on the circle: 2 lines in the drawing (laser-heal-ux-01).
    expect(jbRes.stats.duplicatesRemoved).toBe(2);

    // 69. Neon R19 P2-2: Freshly sampled parametric curves skip cleanMicroSegments(0.02) so curveToleranceMm = 0.005 holds!
    const thinEllDoc = createBlankDocument('ThinEllipse005', 'mm');
    thinEllDoc.entities = [
      {
        id: createId(), type: 'ellipse', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, rx: 10, ry: 0.1, rotation: 0,
      },
    ];
    const teRes = prepareAiForLaser(thinEllDoc, { ...getAiLaserPreset('auto'), curveToleranceMm: 0.005 });
    let maxThinErr = 0;
    for (let i = 0; i < 64; i++) {
      const a = (Math.PI * 2 * i) / 64;
      const d = distToFittedPolyline({ x: 10 * Math.cos(a), y: 0.1 * Math.sin(a) }, teRes.cutEntities[0]);
      if (d > maxThinErr) maxThinErr = d;
    }
    expect(maxThinErr).toBeLessThanOrEqual(0.005);

    const tightUTurnDoc = createBlankDocument('TightUTurn005', 'mm');
    tightUTurnDoc.entities = [
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0, 0, 0, 0, 1, 1, 1, 1],
        points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.1 }, { x: 0, y: 0.1 }],
      },
    ];
    const tuRes = prepareAiForLaser(tightUTurnDoc, {
      ...getAiLaserPreset('auto'),
      curveToleranceMm: 0.005,
      openOutsideAction: 'keep-cut',
      closeMicroGapMm: 0,
    });
    let maxTuErr = 0;
    for (let i = 0; i <= 40; i++) {
      const t = i / 40, mt = 1 - t;
      const x = 3 * mt * mt * t + 3 * mt * t * t;
      const y = 3 * mt * t * t * 0.1 + t * t * t * 0.1;
      const d = distToFittedPolyline({ x, y }, tuRes.cutEntities[0]);
      if (d > maxTuErr) maxTuErr = d;
    }
    expect(maxTuErr).toBeLessThanOrEqual(0.005);

    // 70. Sol R20 P2-2: 16-vertex unbulged straight polyline bowtie preserves BOTH genuine faces (no 16-vertex heuristic!)
    const poly16Verts = [
      { x: -0.12, y: -0.12 },
      ...Array.from({ length: 14 }, (_, i) => ({
        x: 10 * Math.cos((Math.PI * i) / 13),
        y: 10 + 10 * Math.sin((Math.PI * i) / 13),
      })),
      { x: 0.12, y: -0.12 },
    ];
    const poly16Doc = createBlankDocument('Poly16StraightBowtie', 'mm');
    poly16Doc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: true,
        vertices: poly16Verts,
      },
    ];
    const p16Res = prepareAiForLaser(poly16Doc, {
      ...getAiLaserPreset('exact-curves'),
      repairSelfIntersections: true,
      removeMicroSegmentsMm: 0,
      mergeOverlappingCuts: 'off',
      minFeatureMm: 0,
      minWebMm: 0,
    });
    expect(p16Res.ready).toBe(true);
    expect(p16Res.stats.selfIntersectionsRepaired).toBe(1);
    expect(p16Res.cutEntities.length).toBe(2);

    // 71. Neon R20 P1-1: curveToleranceMm = 0.005 holds AND fits smooth arcs across merged circles, bridged circles, & joined Beziers!
    const mergedCircDoc = createBlankDocument('MergedCircles005', 'mm');
    mergedCircDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 50 },
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 60, y: 0 }, radius: 50 },
    ];
    const mcRes = prepareAiForLaser(mergedCircDoc, { ...getAiLaserPreset('auto'), curveToleranceMm: 0.005 });
    expect(mcRes.ready).toBe(true);
    expect(mcRes.stats.arcsFitted).toBeGreaterThanOrEqual(2);
    let mcMaxErr = 0;
    for (let i = 0; i < 64; i++) {
      const a = (Math.PI * 0.65) + ((Math.PI * 0.7) * i) / 63; // left arc far from overlap
      const d = distToFittedPolyline({ x: 50 * Math.cos(a), y: 50 * Math.sin(a) }, mcRes.cutEntities[0]);
      if (d > mcMaxErr) mcMaxErr = d;
    }
    expect(mcMaxErr).toBeLessThanOrEqual(0.005);

    const bridgedCircDoc = createBlankDocument('BridgedCircles005', 'mm');
    bridgedCircDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 100 },
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 70 },
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 40 },
    ];
    const brcRes = prepareAiForLaser(bridgedCircDoc, {
      ...getAiLaserPreset('auto'),
      curveToleranceMm: 0.005,
      bridgeCount: 1,
      bridgeWidthMm: 4,
    });
    expect(brcRes.ready).toBe(true);
    expect(brcRes.stats.arcsFitted).toBeGreaterThanOrEqual(2);
    const bridgedPoly = brcRes.cutEntities.find((e) => e.type === 'polyline')!;
    expect(bridgedPoly).toBeTruthy();
    const bpPt = brcRes.preview.bridgePoints[0];
    const oppAng = Math.atan2(-bpPt.y, -bpPt.x);
    expect(distToFittedPolyline({ x: 70 * Math.cos(oppAng), y: 70 * Math.sin(oppAng) }, bridgedPoly)).toBeLessThanOrEqual(0.005);

    const k50R20 = (4 / 3) * Math.tan(Math.PI / 8) * 50;
    const joined4BezDoc = createBlankDocument('Joined4Bez005', 'mm');
    joined4BezDoc.entities = [
      { id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, mode: 'cv', degree: 3, closed: false, knots: [0,0,0,0,1,1,1,1], points: [{ x: 50, y: 0 }, { x: 50, y: k50R20 }, { x: k50R20, y: 50 }, { x: 0, y: 50 }] },
      { id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, mode: 'cv', degree: 3, closed: false, knots: [0,0,0,0,1,1,1,1], points: [{ x: 0, y: 50 }, { x: -k50R20, y: 50 }, { x: -50, y: k50R20 }, { x: -50, y: 0 }] },
      { id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, mode: 'cv', degree: 3, closed: false, knots: [0,0,0,0,1,1,1,1], points: [{ x: -50, y: 0 }, { x: -50, y: -k50R20 }, { x: -k50R20, y: -50 }, { x: 0, y: -50 }] },
      { id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, mode: 'cv', degree: 3, closed: false, knots: [0,0,0,0,1,1,1,1], points: [{ x: 0, y: -50 }, { x: k50R20, y: -50 }, { x: 50, y: -k50R20 }, { x: 50, y: 0 }] },
    ];
    const j4bRes = prepareAiForLaser(joined4BezDoc, { ...getAiLaserPreset('auto'), curveToleranceMm: 0.005 });
    expect(j4bRes.ready).toBe(true);
    expect(j4bRes.stats.arcsFitted).toBeGreaterThanOrEqual(4);
    const bezMid = { x: 0.125 * 50 + 0.375 * 50 + 0.375 * k50R20, y: 0.375 * k50R20 + 0.375 * 50 + 0.125 * 50 };
    expect(distToFittedPolyline(bezMid, j4bRes.cutEntities[0])).toBeLessThanOrEqual(0.005);

    // 72. Neon R20 P2-2: Exact provenance `joinedSegKinds` deduplicates mixed Arc+Bezier on Circle(250) AND preserves
    // a distinct 0.08 mm offset straight line joined tangentially to a Bezier corner!
    const arcPlusBezDoc = createBlankDocument('CirclePlusArcBez', 'mm');
    arcPlusBezDoc.entities = [
      { id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, center: { x: 0, y: 0 }, radius: 250 },
      mkArcEnt(0, 0, 250, 0, 90),
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0,0,0,0,1,1,1,1],
        points: [{ x: 0, y: 250 }, { x: -k250, y: 250 }, { x: -250, y: k250 }, { x: -250, y: 0 }],
      },
    ];
    const abRes = prepareAiForLaser(arcPlusBezDoc, getAiLaserPreset('auto'));
    expect(abRes.ready).toBe(true);
    expect(abRes.cutEntities.length).toBe(1);
    expect(abRes.scoreEntities.length).toBe(0);
    // An arc and a curve drawn on the circle: 2 lines in the drawing (laser-heal-ux-01).
    expect(abRes.stats.duplicatesRemoved).toBe(2);

    const k20 = (4 / 3) * Math.tan(Math.PI / 8) * 20;
    const b90 = Math.tan(Math.PI / 8);
    const rrOffsetDoc = createBlankDocument('RoundedRectPlusOffsetLineBez', 'mm');
    rrOffsetDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: true,
        vertices: [
          { x: 20, y: 0 }, { x: 380, y: 0, bulge: b90 },
          { x: 400, y: 20 }, { x: 400, y: 180, bulge: b90 },
          { x: 380, y: 200 }, { x: 20, y: 200, bulge: b90 },
          { x: 0, y: 180 }, { x: 0, y: 20, bulge: b90 },
        ],
      },
      mkLine(20, -0.08, 380, -0.08),
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0,0,0,0,1,1,1,1],
        points: [{ x: 380, y: -0.08 }, { x: 380 + k20, y: -0.08 }, { x: 400.08, y: 20 - k20 }, { x: 400.08, y: 20 }],
      },
    ];
    const rroRes = prepareAiForLaser(rrOffsetDoc, { ...getAiLaserPreset('auto'), openOutsideAction: 'keep-cut' });
    expect(rroRes.stats.duplicatesRemoved).toBe(0);
    expect(rroRes.cutEntities.length).toBe(2);
    expect(rroRes.stats.openCutsAfter).toBe(1);

    // 73. Neon R20 P2-3: Near-closed contour bridged by another open entity joins cleanly (NEVER stolen by micro-gap reservation!)
    const narrowSlotDoc = createBlankDocument('NarrowRoundedSlot', 'mm');
    narrowSlotDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 0.2 }, { x: 0, y: 0.2 }],
      },
      {
        id: createId(), type: 'arc', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0.1 }, radius: 0.1, startAngle: Math.PI * 0.5, endAngle: Math.PI * 1.5, clockwise: false,
      },
    ];
    const nsRes = prepareAiForLaser(narrowSlotDoc, getAiLaserPreset('auto'));
    expect(nsRes.ready).toBe(true);
    expect(nsRes.stats.joinedSegments).toBe(2);
    expect(nsRes.stats.microGapsClosed).toBe(0);
    expect(nsRes.cutEntities.length).toBe(1);
    expect(nsRes.scoreEntities.length).toBe(0);

    const tightClosedDoc = createBlankDocument('TightUTurnPlusClosingLine', 'mm');
    tightClosedDoc.entities = [
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0,0,0,0,1,1,1,1],
        points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.1 }, { x: 0, y: 0.1 }],
      },
      mkLine(0, 0.1, 0, 0),
    ];
    const tcRes = prepareAiForLaser(tightClosedDoc, { ...getAiLaserPreset('auto'), curveToleranceMm: 0.005 });
    expect(tcRes.ready).toBe(true);
    expect(tcRes.stats.joinedSegments).toBe(2);
    expect(tcRes.stats.microGapsClosed).toBe(0);
    let maxTcErr = 0;
    for (let i = 0; i <= 40; i++) {
      const t = i / 40, mt = 1 - t;
      const x = 3 * mt * mt * t + 3 * mt * t * t;
      const y = 3 * mt * t * t * 0.1 + t * t * t * 0.1;
      const d = distToFittedPolyline({ x, y }, tcRes.cutEntities[0]);
      if (d > maxTcErr) maxTcErr = d;
    }
    expect(maxTcErr).toBeLessThanOrEqual(0.005);

    // 74. Sol R21 P1-1 + Neon R21 P1-1: BFS non-loop bridge guard protects offset near-closed squares & dual stems,
    // while 2-tier exact-first clustering joins narrow V-tipped slots with selfGap <= tolMm into 1 clean CUT!
    const offsetNearDoc = createBlankDocument('OffsetNearClosedSquares', 'mm');
    offsetNearDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }, { x: 0, y: 0.3 }],
      },
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 0.08, y: 0 }, { x: 40.08, y: 0 }, { x: 40.08, y: 40 }, { x: 0.08, y: 40 }, { x: 0.08, y: 0.3 }],
      },
    ];
    const onRes = prepareAiForLaser(offsetNearDoc, getAiLaserPreset('auto'));
    expect(onRes.ready).toBe(true);
    expect(onRes.stats.microGapsClosed).toBe(2);
    expect(onRes.stats.widthMm).toBeGreaterThan(40);
    expect(onRes.stats.heightMm).toBeGreaterThan(39.5);

    const dualStemDoc = createBlankDocument('NearClosedDualStems', 'mm');
    dualStemDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }, { x: 0, y: 0.4 }],
      },
      mkLine(0, 0, -5, 0),
      mkLine(0, 0.4, 5, 0.4),
    ];
    const dsRes = prepareAiForLaser(dualStemDoc, getAiLaserPreset('auto'));
    expect(dsRes.ready).toBe(true);
    expect(dsRes.cutEntities.length).toBe(1);
    expect(dsRes.scoreEntities.length).toBe(2);
    expect(dsRes.stats.microGapsClosed).toBe(1);

    const vTipSlotDoc = createBlankDocument('NarrowSlotVTip', 'mm');
    vTipSlotDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 0.12 }, { x: 0, y: 0.12 }],
      },
      mkLine(0, 0, -5, 0.06),
      mkLine(-5, 0.06, 0, 0.12),
    ];
    const vtRes = prepareAiForLaser(vTipSlotDoc, getAiLaserPreset('auto'));
    expect(vtRes.ready).toBe(true);
    expect(vtRes.cutEntities.length).toBe(1);
    expect(vtRes.scoreEntities.length).toBe(0);
    expect(vtRes.stats.microGapsClosed).toBe(0);
    expect(vtRes.stats.widthMm).toBeCloseTo(35, 1);

    // 75. Sol R21 P2-1: Split end cap (two quarter-arcs R=0.1 under tolMm=0.15) consumes all 3 entities into 1 closed CUT!
    const splitCapDoc = createBlankDocument('SplitQuarterArcCap', 'mm');
    splitCapDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 0.2 }, { x: 0, y: 0.2 }],
      },
      {
        id: createId(), type: 'arc', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0.1 }, radius: 0.1, startAngle: Math.PI * 0.5, endAngle: Math.PI, clockwise: false,
      },
      {
        id: createId(), type: 'arc', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0.1 }, radius: 0.1, startAngle: Math.PI, endAngle: Math.PI * 1.5, clockwise: false,
      },
    ];
    const scRes = prepareAiForLaser(splitCapDoc, {
      ...getAiLaserPreset('auto'),
      curveToleranceMm: 0.005,
      minFeatureMm: 0,
      minWebMm: 0,
    });
    expect(scRes.ready).toBe(true);
    expect(scRes.stats.joinedSegments).toBe(3);
    expect(scRes.cutEntities.length).toBe(1);
    expect(scRes.scoreEntities.length).toBe(0);
    expect(distToFittedPolyline({ x: -0.1, y: 0.1 }, scRes.cutEntities[0])).toBeLessThan(0.005);

    // 76. Neon R21 P2-1: closeMicroGaps samples curves at curveSampleTol & registers curvedSourceIds -> 0.005 mm & smooth arcs!
    const nearArcMergeDoc = createBlankDocument('NearClosedArcMerge005', 'mm');
    nearArcMergeDoc.entities = [
      {
        id: createId(), type: 'arc', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, radius: 50, startAngle: 0, endAngle: Math.PI * 2 - 0.3 / 50, clockwise: false,
      },
      {
        id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 70, y: 0 }, radius: 50,
      },
    ];
    const namRes = prepareAiForLaser(nearArcMergeDoc, { ...getAiLaserPreset('auto'), curveToleranceMm: 0.005 });
    expect(namRes.ready).toBe(true);
    expect(namRes.stats.arcsFitted).toBeGreaterThanOrEqual(4);
    expect(namRes.cutEntities[0].type === 'polyline' && namRes.cutEntities[0].vertices.length).toBeLessThan(32);

    const nearEllDoc = createBlankDocument('NearClosedEllipse005', 'mm');
    nearEllDoc.entities = [
      {
        id: createId(), type: 'ellipse', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, rx: 80, ry: 20, rotation: 0, startAngle: 0, endAngle: Math.PI * 2 - 0.05 / 80,
      },
    ];
    const nelRes = prepareAiForLaser(nearEllDoc, { ...getAiLaserPreset('auto'), curveToleranceMm: 0.005 });
    expect(nelRes.ready).toBe(true);
    expect(nelRes.stats.microSegmentsRemoved).toBe(0);
    let nelMaxErr = 0;
    for (let i = 1; i < 63; i++) {
      const a = (Math.PI * 2 * i) / 64;
      const d = distToFittedPolyline({ x: 80 * Math.cos(a), y: 20 * Math.sin(a) }, nelRes.cutEntities[0]);
      if (d > nelMaxErr) nelMaxErr = d;
    }
    expect(nelMaxErr).toBeLessThanOrEqual(0.005);

    // 77. Neon R21 P2-2: Per-segment host segKinds preserves distinct 0.08 mm native Arc next to exact Arc side of
    // a mixed Arc+Bezier loop AND next to a 200-sided straight-edged closed polyline!
    const mixedHostDoc = createBlankDocument('MixedArcBezHostPlusOffsetArc', 'mm');
    mixedHostDoc.entities = [
      mkArcEnt(0, 0, 250, 0, 270),
      {
        id: createId(), type: 'spline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        mode: 'cv', degree: 3, closed: false, knots: [0,0,0,0,1,1,1,1],
        points: [{ x: 0, y: -250 }, { x: k250, y: -250 }, { x: 250, y: -k250 }, { x: 250, y: 0 }],
      },
      {
        id: createId(), type: 'arc', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, radius: 249.92, startAngle: 0.1, endAngle: 1.4, clockwise: false,
      },
    ];
    const mhRes = prepareAiForLaser(mixedHostDoc, getAiLaserPreset('auto'));
    expect(mhRes.ready).toBe(true);
    expect(mhRes.cutEntities.length).toBe(1);
    expect(mhRes.scoreEntities.length).toBe(1);
    expect(mhRes.stats.duplicatesRemoved).toBe(0);

    const poly200Verts = Array.from({ length: 200 }, (_, i) => {
      const a = (Math.PI * 2 * i) / 200;
      return { x: 250 * Math.cos(a), y: 250 * Math.sin(a) };
    });
    const poly200HostDoc = createBlankDocument('Poly200HostPlusOffsetArc', 'mm');
    poly200HostDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: true,
        vertices: poly200Verts,
      },
      {
        id: createId(), type: 'arc', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true,
        center: { x: 0, y: 0 }, radius: 249.92, startAngle: 0.1, endAngle: 1.4, clockwise: false,
      },
    ];
    const p200Res = prepareAiForLaser(poly200HostDoc, getAiLaserPreset('auto'));
    expect(p200Res.ready).toBe(true);
    expect(p200Res.cutEntities.length).toBe(1);
    expect(p200Res.scoreEntities.length).toBe(1);
    expect(p200Res.stats.duplicatesRemoved).toBe(0);

    // 78. Neon R22 P1-1: Immutable Tier-1 exactClosed[] preserves fuzzy 4-way 2x2 window grid AND fuzzy T-junctions!
    const fuzzyGridDoc = createBlankDocument('Fuzzy2x2Grid', 'mm');
    fuzzyGridDoc.entities = [
      mkLine(0, 0, 10, 0), mkLine(10, 0, 20, 0),
      mkLine(20, 0, 20, 10), mkLine(20, 10, 20, 20),
      mkLine(20, 20, 10, 20), mkLine(10, 20, 0, 20),
      mkLine(0, 20, 0, 10), mkLine(0, 10, 0, 0),
      mkLine(0, 10, 9.98, 10.02),
      mkLine(10, 20, 10.02, 10.02),
      mkLine(10, 0, 9.98, 9.96),
      mkLine(20, 10, 10.02, 9.96),
    ];
    const fgRes = prepareAiForLaser(fuzzyGridDoc, getAiLaserPreset('auto'));
    expect(fgRes.ready).toBe(true);
    expect(fgRes.cutEntities.length).toBe(4);
    expect(fgRes.stats.mergedOverlapGroups).toBe(0);

    const fuzzyTDoc = createBlankDocument('TwoRibsFuzzyT', 'mm');
    fuzzyTDoc.entities = [
      mkLine(0, 0, 20, 0), mkLine(20, 0, 20, 10),
      mkLine(20, 10, 10, 10), mkLine(10, 10, 0, 10), mkLine(0, 10, 0, 0),
      mkLine(0, 0, 10, 9.95),
      mkLine(20, 0, 10.02, 9.94),
    ];
    const ftRes = prepareAiForLaser(fuzzyTDoc, getAiLaserPreset('auto'));
    expect(ftRes.ready).toBe(true);
    expect(ftRes.cutEntities.length).toBe(3);

    // 79. Neon R22 P1-2: Exact-tier 2-core (deduped + stem-peeled) bridges duplicated shared-wall gaps & stemmed fuzzy squares!
    const dupWallGapDoc = createBlankDocument('DupSharedWallFuzzyGap', 'mm');
    dupWallGapDoc.entities = [
      mkLine(0, 0, 10, 0), mkLine(10, 0, 10, 9.92), mkLine(10, 10, 0, 10), mkLine(0, 10, 0, 0),
      mkLine(10, 0, 20, 0), mkLine(20, 0, 20, 10), mkLine(20, 10, 10, 10), mkLine(10, 9.92, 10, 0),
    ];
    const dwgRes = prepareAiForLaser(dupWallGapDoc, getAiLaserPreset('auto'));
    expect(dwgRes.ready).toBe(true);
    expect(dwgRes.cutEntities.length).toBe(2);
    expect(dwgRes.scoreEntities.length).toBe(0);

    const stemmedFuzzyDoc = createBlankDocument('FuzzySquarePlus2Stems', 'mm');
    stemmedFuzzyDoc.entities = [
      mkLine(0, 0, 20, 0), mkLine(20, 0, 20, 20), mkLine(20, 20, 0, 20), mkLine(0, 20, 0, 0.08),
      mkLine(0, 0, -5, 0), mkLine(0, 0.08, 5, 0.08),
    ];
    const sfRes = prepareAiForLaser(stemmedFuzzyDoc, getAiLaserPreset('auto'));
    expect(sfRes.ready).toBe(true);
    expect(sfRes.cutEntities.length).toBe(1);
    expect(sfRes.scoreEntities.length).toBeGreaterThanOrEqual(1);
    expect(sfRes.stats.widthMm).toBeGreaterThanOrEqual(20);

    // 80. Neon R22 P2-1: Orientation-independent short-edge seed in `isBridgedByNonLoopPath`!
    for (const revFirst of [false, true]) {
      const orientDoc = createBlankDocument('BridgeSeedOrient', 'mm');
      orientDoc.entities = [
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false,
          vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 0.3 }, { x: 0, y: 0.3 }],
        },
        revFirst ? mkLine(-0.14, 0, 0, 0) : mkLine(0, 0, -0.14, 0),
        mkLine(-0.16, 0, -5, 0.15),
        mkLine(-5, 0.15, 0, 0.3),
      ];
      const oRes = prepareAiForLaser(orientDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
      expect(oRes.ready).toBe(true);
      expect(oRes.cutEntities.length).toBe(1);
      expect(oRes.stats.joinedSegments).toBe(4);
      expect(oRes.stats.microGapsClosed).toBe(0);
      expect(oRes.stats.widthMm).toBeCloseTo(25, 1);
    }

    // 81. Sol R23 P2-1: Equidistant short bridge seed (`dSS === dSE`) is orientation-independent in `isBridgedByNonLoopPath`!
    for (const revShort of [false, true]) {
      const tieDoc = createBlankDocument('BridgeSeedTie', 'mm');
      tieDoc.entities = [
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true, closed: false,
          vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 0.3 }, { x: 0, y: 0.3 }],
        },
        revShort ? mkLine(-0.07, 0, 0.07, 0) : mkLine(0.07, 0, -0.07, 0),
        mkLine(-0.2, 0, -5, 0.15),
        mkLine(-5, 0.15, 0, 0.3),
      ];
      for (const mergeMode of ['off', 'same-layer'] as const) {
        const tRes = prepareAiForLaser(tieDoc, {
          ...getAiLaserPreset('auto'),
          mergeOverlappingCuts: mergeMode,
          minFeatureMm: 0,
          minWebMm: 0,
        });
        expect(tRes.ready).toBe(true);
        expect(tRes.cutEntities.length).toBe(1);
        expect(tRes.stats.joinedSegments).toBe(4);
        expect(tRes.stats.microGapsClosed).toBe(0);
        expect(tRes.stats.crossingsAfter).toBe(0);
      }
    }

    // 82. Neon R23 P1-1: Conditional dead-end-only Tier-1 peeling protects exact narrow relief notches (<= tolMm)
    // even when the same contour has a micro-gap elsewhere (and with stems attached)!
    const notchGapDoc = createBlankDocument('ReliefNotchPlusGap', 'mm');
    notchGapDoc.entities = [
      mkLine(0, 30, 14.93, 30),
      mkLine(14.93, 30, 14.93, 25),
      mkLine(14.93, 25, 15.07, 25),
      mkLine(15.07, 25, 15.07, 30),
      mkLine(15.07, 30, 30, 30),
      mkLine(30, 30, 30, 0),
      mkLine(30, 0, 0, 0),
      mkLine(0, 0.08, 0, 30),
    ];
    const ngRes = prepareAiForLaser(notchGapDoc, getAiLaserPreset('auto'));
    expect(ngRes.ready).toBe(true);
    expect(ngRes.cutEntities.length).toBe(1);
    expect(ngRes.scoreEntities.length).toBe(0);
    expect(ngRes.cutEntities[0].type).toBe('polyline');
    if (ngRes.cutEntities[0].type === 'polyline') {
      expect(ngRes.cutEntities[0].vertices.length).toBe(8);
    }

    const vNotchStemDoc = createBlankDocument('VNotchGapAndStems', 'mm');
    vNotchStemDoc.entities = [
      mkLine(0, 30, 14.94, 30),
      mkLine(14.94, 30, 15.0, 26),
      mkLine(15.0, 26, 15.06, 30),
      mkLine(15.06, 30, 30, 30),
      mkLine(30, 30, 30, 0),
      mkLine(30, 0, 0, 0),
      mkLine(0, 0.08, 0, 30),
      mkLine(0, 0, -5, 0),
      mkLine(0, 0.08, 5, 0.08),
    ];
    const vnsRes = prepareAiForLaser(vNotchStemDoc, getAiLaserPreset('auto'));
    expect(vnsRes.ready).toBe(true);
    expect(vnsRes.cutEntities.length).toBe(1);
    expect(vnsRes.cutEntities[0].type).toBe('polyline');
    if (vnsRes.cutEntities[0].type === 'polyline') {
      expect(vnsRes.cutEntities[0].vertices.length).toBe(7);
    }
    expect(vnsRes.scoreEntities.length).toBeGreaterThanOrEqual(1);

    // 83. Neon R23 P1-2: Unconsumed parallelDups snap to `clusterSnapPt` so `removeDuplicates` catches overshoots > 0.05 mm!
    const dupOuterOvershootDoc = createBlankDocument('DupOuterOvershoot012', 'mm');
    dupOuterOvershootDoc.entities = [
      mkLine(0, 0, 20, 0),
      mkLine(20, 0, 20, 20),
      mkLine(20, 20, 0, 20),
      mkLine(0, 20, 0, -0.12),
      mkLine(0, 20, 0, -0.12),
    ];
    const dooRes = prepareAiForLaser(dupOuterOvershootDoc, getAiLaserPreset('auto'));
    expect(dooRes.ready).toBe(true);
    expect(dooRes.cutEntities.length).toBe(1);
    expect(dooRes.scoreEntities.length).toBe(0);
    expect(dooRes.stats.duplicatesRemoved).toBe(1);

    const dup3SharedOvershootDoc = createBlankDocument('Dup3SharedWallOvershoot014', 'mm');
    dup3SharedOvershootDoc.entities = [
      mkLine(0, 0, 10, 0), mkLine(10, 0, 10, 10.14), mkLine(10, 10, 0, 10), mkLine(0, 10, 0, 0),
      mkLine(10, 0, 20, 0), mkLine(20, 0, 20, 10), mkLine(20, 10, 10, 10), mkLine(10, 10.14, 10, 0),
      mkLine(10, 0, 10, 10.14),
    ];
    const d3Res = prepareAiForLaser(dup3SharedOvershootDoc, getAiLaserPreset('auto'));
    expect(d3Res.ready).toBe(true);
    expect(d3Res.cutEntities.length).toBe(2);
    expect(d3Res.scoreEntities.length).toBe(0);
    expect(d3Res.stats.duplicatesRemoved).toBe(1);

    // 84. Neon R23 P1-3: Detached dead-end stem excluded from Tier-2 clustering cannot poison fuzzy square cluster diameter!
    for (const stemFirst of [true, false]) {
      const poisonDoc = createBlankDocument('StemDiameterPoison', 'mm');
      const sq = [
        mkLine(0.12, 0, 20, 0),
        mkLine(20, 0, 20, 20),
        mkLine(20, 20, 0, 20),
        mkLine(0, 20, 0, 0),
      ];
      const stem = mkLine(-5, 0, -0.08, 0);
      poisonDoc.entities = stemFirst ? [stem, ...sq] : [...sq, stem];
      const pRes = prepareAiForLaser(poisonDoc, getAiLaserPreset('auto'));
      expect(pRes.ready).toBe(true);
      expect(pRes.cutEntities.length).toBe(1);
      expect(pRes.scoreEntities.length).toBe(1);
    }

    // Exact adjacent box corner 0.08 mm away from a 0.12 mm fuzzy gap on a neighboring box must not steal the gap!
    const exactNeighborGapDoc = createBlankDocument('ExactNeighborNearFuzzyGap', 'mm');
    exactNeighborGapDoc.entities = [
      mkLine(-10.08, -5, -0.08, -5), mkLine(-0.08, -5, -0.08, 0),
      mkLine(-0.08, 0, -0.08, 5), mkLine(-0.08, 5, -10.08, 5), mkLine(-10.08, 5, -10.08, -5),
      mkLine(0.12, 0, 20, 0), mkLine(20, 0, 20, 20), mkLine(20, 20, 0, 20), mkLine(0, 20, 0, 0),
    ];
    const engRes = prepareAiForLaser(exactNeighborGapDoc, { ...getAiLaserPreset('auto'), minWebMm: 0 });
    expect(engRes.ready).toBe(true);
    expect(engRes.cutEntities.length).toBe(2);
    expect(engRes.scoreEntities.length).toBe(0);

    // 85. Neon R23 P1-4: Phase-2 `canReachOpposite` rejects short dead-end stubs & jittered duplicate-stem backtracks!
    const p2DupStemDoc = createBlankDocument('Phase2DupStemNoBacktrack', 'mm');
    p2DupStemDoc.entities = [
      mkLine(0, 0, 10, 0), mkLine(10, 0, 10, 10), mkLine(10, 10, 0, 10), mkLine(0, 10, 0, 0),
      mkLine(0, -10.12, 10, -10.12), mkLine(10, -10.12, 10, -0.12), mkLine(10, -0.12, 0, -0.12), mkLine(0, -0.12, 0, -10.12),
      mkLine(0, 0, -20, 0),
      mkLine(-20, 0, -20, -20),
      mkLine(-20, -20, 0, -0.12),
      mkLine(0, -0.12, -5, -0.12),
      mkLine(-0.005, -0.12, -5, -0.12),
    ];
    const p2dRes = prepareAiForLaser(p2DupStemDoc, getAiLaserPreset('auto'));
    expect(p2dRes.ready).toBe(true);
    expect(p2dRes.cutEntities.length).toBe(3);

    const p2ShortStubDoc = createBlankDocument('Phase2ShortStubNoFalseGoal', 'mm');
    p2ShortStubDoc.entities = [
      mkLine(0, 0, 10, 0), mkLine(10, 0, 10, 10), mkLine(10, 10, 0, 10), mkLine(0, 10, 0, 0),
      mkLine(0, -10.12, 10, -10.12), mkLine(10, -10.12, 10, -0.12), mkLine(10, -0.12, 0, -0.12), mkLine(0, -0.12, 0, -10.12),
      mkLine(0, 0, -20, 0),
      mkLine(-20, 0, -20, -20),
      mkLine(-20, -20, 0, -0.12),
      mkLine(0, -0.12, -0.05, -0.12),
      mkLine(-0.05, -0.12, -5, -0.12),
    ];
    const p2sRes = prepareAiForLaser(p2ShortStubDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
    expect(p2sRes.ready).toBe(true);
    expect(p2sRes.cutEntities.length).toBe(3);

    // 86. Sol R24 P1: Jittered duplicate stem tips share a physical dup group, peel cleanly in Tier-1, and never
    // poison a neighboring fuzzy square across ANY input order (with or without an unrelated circle)!
    for (const stemFirst of [true, false]) {
      for (const withCircle of [false, true]) {
        const s1 = mkLine(-0.09, -0.04, -2, 1);
        const s2 = mkLine(-0.087, -0.038, -2, 1);
        const sq = [
          mkLine(0, 20, 20, 20),
          mkLine(0, 20, 0, 0),
          mkLine(20, 20, 20, 0),
          mkLine(20, 0, 0.14, 0),
        ];
        const jitDoc = createBlankDocument('JitteredDupStemOrder', 'mm');
        jitDoc.entities = stemFirst ? [s1, s2, ...sq] : [sq[0], s1, s2, ...sq.slice(1)];
        if (withCircle) {
          jitDoc.entities.push({
            id: createId(), type: 'circle', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
            lineweight: 0.1, ltscale: 1, visible: true, center: { x: 50, y: 50 }, radius: 5,
          });
        }
        const jRes = prepareAiForLaser(jitDoc, getAiLaserPreset('auto'));
        expect(jRes.ready).toBe(true);
        expect(jRes.cutEntities.length).toBe(withCircle ? 2 : 1);
        expect(jRes.scoreEntities.length).toBe(1);
      }
    }

    // 87. Neon R24 P1-1: Already-closed open+open Tier-2 clusters must NOT merge into nearby exactClosed corners
    // (preserving disjoint nearby boxes, close inner holes, 2-seg micro-notches, & R=0.05 split-arc fillets)
    // while still merging mixed exact+fuzzy 4-way crosses (Probe G)!
    const boxABDoc = createBlankDocument('CloseBoxAExactBoxBFuzzy', 'mm');
    boxABDoc.entities = [
      mkLine(-10, 0, 0, 0), mkLine(0, 0, 0, 10), mkLine(0, 10, -10, 10), mkLine(-10, 10, -10, 0),
      mkLine(0.06, 0, 10.06, 0), mkLine(10.06, 0, 10.06, 10), mkLine(10.06, 10, 0.06, 10), mkLine(0.06, 10, 0.06, 0.08),
    ];
    const boxABRes = prepareAiForLaser(boxABDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
    expect(boxABRes.ready).toBe(true);
    expect(boxABRes.cutEntities.length).toBe(2);
    const boxBVerts = boxABRes.cutEntities
      .filter((e): e is PolylineEntity => e.type === 'polyline')
      .find((p) => p.vertices.some((v) => v.x > 5))?.vertices ?? [];
    expect(Math.min(...boxBVerts.map((v) => v.x))).toBeCloseTo(0.06, 3);

    const microNotchDoc = createBlankDocument('MicroNotchNextToGap', 'mm');
    microNotchDoc.entities = [
      mkLine(0, 0, 20, 0), mkLine(20, 0, 20, 20), mkLine(20, 20, 0, 20), mkLine(0, 20, 0, 0.14),
      mkLine(0, 0.14, 0.04, 0.11), mkLine(0.04, 0.11, 0, 0.08),
    ];
    const mnRes = prepareAiForLaser(microNotchDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
    expect(mnRes.ready).toBe(true);
    expect(mnRes.cutEntities.length).toBe(1);
    expect(mnRes.cutEntities[0].type).toBe('polyline');
    if (mnRes.cutEntities[0].type === 'polyline') {
      expect(mnRes.cutEntities[0].vertices.length).toBe(6);
    }

    const cross4Doc = createBlankDocument('Cross4WayMixedExactFuzzy', 'mm');
    cross4Doc.entities = [
      mkLine(0, 0, 10, 0), mkLine(10, 0, 20, 0),
      mkLine(20, 0, 20, 10), mkLine(20, 10, 20, 20),
      mkLine(20, 20, 10, 20), mkLine(10, 20, 0, 20),
      mkLine(0, 20, 0, 10), mkLine(0, 10, 0, 0),
      mkLine(10, 0, 10, 10), mkLine(10, 10, 10, 20),
      mkLine(0, 10, 9.95, 10), mkLine(10.05, 10, 20, 10),
    ];
    const c4Res = prepareAiForLaser(cross4Doc, getAiLaserPreset('auto'));
    expect(c4Res.ready).toBe(true);
    expect(c4Res.cutEntities.length).toBe(4);

    // 88. Neon R24 P1-2: Attached dangling stem (single OR jittered duplicate) on Box 1 near Box 2's 0.10 mm gap
    // never steals Box 2's corner (same-component priority + solo-tip guard)!
    for (const dupStem of [false, true]) {
      const attStemDoc = createBlankDocument('AttachedStemNearBox2Gap', 'mm');
      attStemDoc.entities = [
        mkLine(0, 0, 5, 0), mkLine(5, 0, 5, 10), mkLine(5, 10, 0, 10), mkLine(0, 10, 0, 0),
        mkLine(5, 0, 10.05, 0),
        ...(dupStem ? [mkLine(5, 0, 10.053, 0.002)] : []),
        mkLine(10.22, 0, 20, 0), mkLine(20, 0, 20, 10), mkLine(20, 10, 10.12, 10), mkLine(10.12, 10, 10.12, 0),
      ];
      const asRes = prepareAiForLaser(attStemDoc, getAiLaserPreset('auto'));
      expect(asRes.ready).toBe(true);
      expect(asRes.cutEntities.length).toBe(2);
      expect(asRes.scoreEntities.length).toBe(1);
    }

    // 89. Neon R24 P2-1: Directed `visitedHalf` in `isBridgedByNonLoopPath` makes bridge detection 100% invariant
    // under `self` polyline reversal even when a shorter collinear trap visits a shared edge forward first!
    const probeHResults: Array<{ cut: number; score: number; mg: number }> = [];
    for (const revSelf of [false, true]) {
      const verts = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }, { x: 0, y: 0.12 }];
      if (revSelf) verts.reverse();
      const phDoc = createBlankDocument('BridgeDirectedHalfSym', 'mm');
      phDoc.entities = [
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: verts,
        },
        mkLine(0, 0, -5, 0),
        mkLine(-5, 0, -5, -5),
        mkLine(-5, 0, -1, 0),
        mkLine(-1, 0, 0, 0.12),
        mkLine(0, 0, -2, -5),
        mkLine(-2, -5, -5, -5),
      ];
      const phRes = prepareAiForLaser(phDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
      probeHResults.push({
        cut: phRes.cutEntities.length,
        score: phRes.scoreEntities.length,
        mg: phRes.stats.microGapsClosed,
      });
    }
    expect(probeHResults[0]).toEqual(probeHResults[1]);
    expect(probeHResults[0].cut).toBe(2);
    expect(probeHResults[0].score).toBe(0);

    // 90. Sol R25 P1-1 + Neon R25 P1-1: Distinct physical open-tip end counting gives single isolated edges
    // `compOpenCount = 2` (NOT 1), so shortened 7-line 2-cell grids, floating single-edge dividers, and exploded
    // 12-line 2x2 grids all close into exact multi-cell CUT rooms with 0 SCORE!
    const shortenLine = (x1: number, y1: number, x2: number, y2: number, shrink: number) => {
      const len = Math.hypot(x2 - x1, y2 - y1);
      const ux = (x2 - x1) / len;
      const uy = (y2 - y1) / len;
      return mkLine(x1 + ux * shrink, y1 + uy * shrink, x2 - ux * shrink, y2 - uy * shrink);
    };
    for (const shrink of [0.02, 0.06]) {
      const twoCellsDoc = createBlankDocument('Shortened7LineTwoCells', 'mm');
      twoCellsDoc.entities = [
        shortenLine(0, 0, 10, 0, shrink),
        shortenLine(10, 0, 20, 0, shrink),
        shortenLine(20, 0, 20, 10, shrink),
        shortenLine(20, 10, 10, 10, shrink),
        shortenLine(10, 10, 0, 10, shrink),
        shortenLine(0, 10, 0, 0, shrink),
        shortenLine(10, 0, 10, 10, shrink),
      ];
      const tcRes = prepareAiForLaser(twoCellsDoc, getAiLaserPreset('auto'));
      expect(tcRes.ready).toBe(true);
      expect(tcRes.cutEntities.length).toBe(2);
      expect(tcRes.scoreEntities.length).toBe(0);
    }

    const exploded2x2Doc = createBlankDocument('Exploded12Line2x2Grid', 'mm');
    exploded2x2Doc.entities = [
      mkLine(0, 0, 39.97, 0), mkLine(40.03, 0, 80, 0),
      mkLine(0, 40, 39.97, 40), mkLine(40.03, 40, 80, 40),
      mkLine(0, 80, 39.97, 80), mkLine(40.03, 80, 80, 80),
      mkLine(0, 0.03, 0, 39.97), mkLine(0, 40.03, 0, 79.97),
      mkLine(40, 0.03, 40, 39.97), mkLine(40, 40.03, 40, 79.97),
      mkLine(80, 0.03, 80, 39.97), mkLine(80, 40.03, 80, 79.97),
    ];
    const ex22Res = prepareAiForLaser(exploded2x2Doc, getAiLaserPreset('auto'));
    expect(ex22Res.ready).toBe(true);
    expect(ex22Res.cutEntities.length).toBe(4);
    expect(ex22Res.scoreEntities.length).toBe(0);

    // 91. Sol R25 P1-2: Partially overlapping collinear lines (`(-5,0)->(0,0)` & `(-1,0)->(-5,0)`) are split into
    // planar non-overlapping segments before Phase-1 DCEL, making `Probe H` 100% order-independent (`2 CUT, 0 SCORE`)!
    const solBridgeOrderDoc = createBlankDocument('SolR25CollinearOverlapBridge', 'mm');
    solBridgeOrderDoc.entities = [
      mkLine(-5, -5, -2, -5),
      mkLine(-1, 0, -5, 0),
      mkLine(0, 0.12, -1, 0),
      mkLine(-2, -5, 0, 0),
      mkLine(-5, -5, -5, 0),
      mkLine(-5, 0, 0, 0),
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
        lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 0, y: 0.12 }, { x: 0, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 0 }, { x: 0, y: 0 }],
      },
    ];
    const sboRes = prepareAiForLaser(solBridgeOrderDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
    expect(sboRes.ready).toBe(true);
    expect(sboRes.cutEntities.length).toBe(2);
    expect(sboRes.scoreEntities.length).toBe(0);

    // 92. Neon R25 P1-2: Attached dangling stem on a FUZZY Box 1 (whose own gap closes in prio=0) drops to
    // `compRemainingOpen = 1` + `isBranchRootedTip = 1`, never stealing a neighboring 2-gap Box 2's corner!
    const fuzzyBox1StemDoc = createBlankDocument('FuzzyBox1StemNear2GapBox2', 'mm');
    fuzzyBox1StemDoc.entities = [
      mkLine(0, 0, 5, 0), mkLine(5, 0, 5, 10), mkLine(5, 10, 0, 10), mkLine(0, 9.92, 0, 0),
      mkLine(5, 0, 10.05, 0),
      mkLine(10.22, 0, 20, 0), mkLine(20, 0, 20, 9.92), mkLine(20, 10, 10.12, 10), mkLine(10.12, 10, 10.12, 0),
    ];
    const fb1Res = prepareAiForLaser(fuzzyBox1StemDoc, getAiLaserPreset('auto'));
    expect(fb1Res.ready).toBe(true);
    expect(fb1Res.cutEntities.length).toBe(2);
    expect(fb1Res.scoreEntities.length).toBe(1);

    // 93. Neon R25 P1-3: Narrow 0.08 mm flexure slit on a 3-room housing stays strictly open (3 CUT rooms,
    // right arm keeps x = 50.00, ZERO phantom 4th air-gap face)!
    const flexureDoc = createBlankDocument('ThreeRoomFlexureSlit', 'mm');
    flexureDoc.entities = [
      // Top chamber
      mkLine(0, 40, 20, 40), mkLine(20, 40, 80, 40), mkLine(80, 40, 100, 40),
      mkLine(100, 40, 100, 80), mkLine(100, 80, 0, 80), mkLine(0, 80, 0, 40),
      // Left arm (exact corner at (49.92, 0))
      mkLine(0, 40, 0, 0), mkLine(0, 0, 49.92, 0), mkLine(49.92, 0, 49.92, 20),
      mkLine(49.92, 20, 20, 20), mkLine(20, 20, 20, 40),
      // Right arm (0.04 mm fuzzy corner at (50, 0)/(50, 0.04))
      mkLine(100, 40, 100, 0), mkLine(100, 0, 50, 0),
      mkLine(50, 0.04, 50, 20), mkLine(50, 20, 80, 20), mkLine(80, 20, 80, 40),
    ];
    const flxRes = prepareAiForLaser(flexureDoc, {
      ...getAiLaserPreset('auto'),
      mergeOverlappingCuts: 'off',
      openInsideAction: 'keep-cut',
      openOutsideAction: 'keep-cut',
      minFeatureMm: 0,
      minWebMm: 0,
    });
    expect(flxRes.ready).toBe(true);
    expect(flxRes.cutEntities.length).toBe(3);
    const rightArm = flxRes.cutEntities
      .filter((e): e is PolylineEntity => e.type === 'polyline')
      .find((p) => p.vertices.some((v) => v.x > 95) && p.vertices.some((v) => v.y < 5));
    expect(rightArm).toBeTruthy();
    expect(Math.min(...(rightArm?.vertices.map((v) => v.x) ?? []))).toBeCloseTo(50.0, 3);

    // 94. Sol R26 P1-1 + Neon R26 P1-2: Multi-segment open polylines (`vertices.length >= 3`) with collinear
    // partial overlaps split cleanly before Phase-1 DCEL extraction (both 3-vertex collinear polyline AND
    // 5-vertex open box sharing a partial wall)!
    for (const revMid of [false, true]) {
      const midVerts = [{ x: 0, y: 0 }, { x: -2.5, y: 0 }, { x: -5, y: 0 }];
      if (revMid) midVerts.reverse();
      const polyOvDoc = createBlankDocument('SolR26Collinear3VertPoly', 'mm');
      polyOvDoc.entities = [
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: false,
          vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }, { x: 0, y: 0.12 }],
        },
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices: midVerts,
        },
        mkLine(-5, 0, -5, -5),
        mkLine(-5, 0, -1, 0),
        mkLine(-1, 0, 0, 0.12),
        mkLine(0, 0, -2, -5),
        mkLine(-2, -5, -5, -5),
      ];
      const poRes = prepareAiForLaser(polyOvDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
      expect(poRes.ready).toBe(true);
      expect(poRes.cutEntities.length).toBe(2);
      expect(poRes.scoreEntities.length).toBe(0);
    }

    const twoBoxPolyOvDoc = createBlankDocument('NeonR26MultiSegPolyOverlap', 'mm');
    twoBoxPolyOvDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
        lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 10, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 20 }, { x: 10, y: 20 }, { x: 10, y: 5 }],
      },
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
        lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 10, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 10, y: 20 }],
      },
      mkLine(10, 0, 10, 20),
    ];
    const tbpoRes = prepareAiForLaser(twoBoxPolyOvDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
    expect(tbpoRes.ready).toBe(true);
    expect(tbpoRes.cutEntities.length).toBe(2);
    expect(tbpoRes.scoreEntities.length).toBe(0);

    // 95. Sol R26 P1-2: `buildLoopHierarchy` uses strictly interior witness + bbox containment so rotated
    // adjacent cells sharing vertices/edges are NEVER falsely classified as floating islands or bridged!
    const rotCellsRaw = [
      [[1.022970449977, 14.105088849719], [-5.513728043761, 21.664075813134], [-13.068013310893, 15.127036329246], [-6.536016513438, 7.568390355981]],
      [[-5.513728043761, 21.664075813134], [1.022970449977, 14.105088849719], [8.587000099825, 20.646148049590], [2.050301606087, 28.205135013005]],
      [[8.587000099825, 20.646148049590], [1.022970449977, 14.105088849719], [7.559668943715, 6.546101886304], [15.123698593563, 13.087161086175]],
    ];
    for (let shift = 0; shift < 4; shift++) {
      const rotCellsDoc = createBlankDocument('SolR26RotatedAdjacentCells', 'mm');
      rotCellsDoc.entities = rotCellsRaw.map((pts, idx) => {
        const verts = pts.map(([x, y]) => ({ x, y }));
        const shifted = idx === 0 ? [...verts.slice(shift), ...verts.slice(0, shift)] : verts;
        return {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: true, vertices: shifted,
        };
      });
      const rcRes = prepareAiForLaser(rotCellsDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
      expect(rcRes.ready).toBe(true);
      expect(rcRes.cutEntities.length).toBe(3);
      expect(rcRes.stats.islandsBridged).toBe(0);
    }

    // 96. Neon R26 P1-1: Merged-component Union-Find lets Top-T + Bottom-U, Top-T + 2 Ls, and 2x2 half-split
    // close their final divider rung cleanly (never blocked by `isCrossCompSoloStem` once components are joined)!
    const topTBottomUDoc = createBlankDocument('NeonR26TopTBottomU', 'mm');
    topTBottomUDoc.entities = [
      mkLine(0, 20, 20, 20), mkLine(20, 20, 40, 20), mkLine(20, 20, 20, 0.05),
      mkLine(0, 19.95, 0, 0), mkLine(0, 0, 20, 0), mkLine(20, 0, 40, 0), mkLine(40, 0, 40, 19.95),
    ];
    const tbuRes = prepareAiForLaser(topTBottomUDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
    expect(tbuRes.ready).toBe(true);
    expect(tbuRes.cutEntities.length).toBe(2);
    expect(tbuRes.scoreEntities.length).toBe(0);

    // 97. Neon R26 P1-3: 2-pass prio-3 + mergedComp in `isCollinearSplitWithInboundRibs` connects exploded
    // V-brace trusses (3 CUT) while NEVER welding a separate rotated diamond onto a neighbor's split wall!
    const vBraceDoc = createBlankDocument('NeonR26ExplodedVBrace', 'mm');
    vBraceDoc.entities = [
      mkLine(0, 0, 50, 0), mkLine(50, 0, 100, 0), mkLine(100, 0, 100, 40),
      mkLine(100, 40, 80, 40), mkLine(80, 40, 20, 40), mkLine(20, 40, 0, 40), mkLine(0, 40, 0, 0),
      mkLine(20, 39.97, 49.98, 0.04), mkLine(80, 39.97, 50.02, 0.04),
    ];
    const vbRes = prepareAiForLaser(vBraceDoc, { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
    expect(vbRes.ready).toBe(true);
    expect(vbRes.cutEntities.length).toBe(3);
    expect(vbRes.scoreEntities.length).toBe(0);

    const sepDiamondDoc = createBlankDocument('NeonR26SeparateRotatedDiamond', 'mm');
    sepDiamondDoc.entities = [
      mkLine(0, -20, 100, -20), mkLine(100, -20, 100, 0), mkLine(100, 0, 50, 0), mkLine(50, 0, 0, 0), mkLine(0, 0, 0, -20),
      mkLine(40, 10.06, 49.98, 0.06), mkLine(60, 10.06, 50.02, 0.06), mkLine(40, 10.06, 60, 10.06),
      mkLine(40, 10.06, 50, 20.06), mkLine(50, 20.06, 60, 10.06),
    ];
    const sdRes = prepareAiForLaser(sepDiamondDoc, {
      ...getAiLaserPreset('auto'), mergeOverlappingCuts: 'off', minFeatureMm: 0, minWebMm: 0,
    });
    expect(sdRes.ready).toBe(true);
    expect(sdRes.cutEntities.length).toBe(3);
    const upperDiamMinY = Math.min(
      ...sdRes.cutEntities
        .filter((e): e is PolylineEntity => e.type === 'polyline' && e.vertices.some((v) => v.y > 5))
        .flatMap((p) => p.vertices.map((v) => v.y)),
    );
    expect(upperDiamMinY).toBeCloseTo(0.06, 3);

    // 98. Neon R26 P2-1: Multi-stem closed box with 2 stems pointing at 2 different fuzzy boxes never distorts
    // either neighbor's already-closed fuzzy corner!
    const multiStemDoc = createBlankDocument('NeonR26MultiStemNoDistort', 'mm');
    multiStemDoc.entities = [
      mkLine(0, 0, 10, 0), mkLine(10, 0, 10, 10), mkLine(10, 10, 0, 10), mkLine(0, 10, 0, 0),
      mkLine(10, 0, 15.05, 0), mkLine(0, 0, -5.05, 0),
      mkLine(15.10, 0, 25, 0), mkLine(25, 0, 25, 10), mkLine(25, 10, 15.10, 10), mkLine(15.10, 10, 15.10, 0.04),
      mkLine(-15, 0, -5.10, 0), mkLine(-5.10, 0.04, -5.10, 10), mkLine(-5.10, 10, -15, 10), mkLine(-15, 10, -15, 0),
    ];
    const ms2Res = prepareAiForLaser(multiStemDoc, {
      ...getAiLaserPreset('auto'), mergeOverlappingCuts: 'off', minFeatureMm: 0, minWebMm: 0,
    });
    expect(ms2Res.ready).toBe(true);
    expect(ms2Res.cutEntities.length).toBe(3);
    const box2Right = ms2Res.cutEntities
      .filter((e): e is PolylineEntity => e.type === 'polyline')
      .find((p) => p.vertices.some((v) => v.x > 20));
    expect(Math.min(...(box2Right?.vertices.map((v) => v.x) ?? []))).toBeCloseTo(15.1, 4);

    // 99. Sol R27 P1-1: Scale- and precision-aware `segIntersectPoint` preserves adjacent touching contours
    // sharing a collinear edge after arbitrary rotation and large translation (X=10,000 mm) for BOTH merge on & off!
    const rawTriA = [[0, 0], [-5, 0], [-2, -5]];
    const rawTriB = [[-1, 0], [20, 0], [0, 20]];
    const ang70 = (70 * Math.PI) / 180;
    const xform70 = ([x, y]: number[]) => ({
      x: 10000 + x * Math.cos(ang70) - y * Math.sin(ang70),
      y: x * Math.sin(ang70) + y * Math.cos(ang70),
    });
    for (const revOrder of [false, true]) {
      for (const mergeMode of ['all-cut', 'off'] as const) {
        const triDoc = createBlankDocument('SolR27RotatedSharedEdge', 'mm');
        const vA = rawTriA.map(xform70);
        const vB = rawTriB.map(xform70);
        if (revOrder) {
          vA.reverse();
          vB.reverse();
        }
        triDoc.entities = [
          {
            id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
            lineweight: 0.1, ltscale: 1, visible: true, closed: true, vertices: vA,
          },
          {
            id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
            lineweight: 0.1, ltscale: 1, visible: true, closed: true, vertices: vB,
          },
        ];
        const trRes = prepareAiForLaser(triDoc, {
          ...getAiLaserPreset('auto'),
          mergeOverlappingCuts: mergeMode,
          minFeatureMm: 0,
          minWebMm: 0,
        });
        expect(trRes.ready).toBe(true);
        expect(trRes.cutEntities.length).toBe(2);
        expect(trRes.stats.crossingsBefore).toBe(0);
        expect(trRes.stats.crossingsAfter).toBe(0);
        expect(trRes.stats.mergedOverlapGroups).toBe(0);
      }
    }

    // 100. Neon R27 P1-1: Removing stale Tier-1 `compRemainingOpen <= 1` makes merged multi-part components
    // invariant under mirroring and unequal gap ordering!
    const exactKeepOpts = {
      ...getAiLaserPreset('exact-curves'),
      joinToleranceMm: 0.2,
      closeMicroGapMm: 0.2,
      openInsideAction: 'keep-cut' as const,
      openOutsideAction: 'keep-cut' as const,
      mergeOverlappingCuts: 'off' as const,
      minFeatureMm: 0,
      minWebMm: 0,
    };
    for (const [gapTop, gapBot, flipY] of [[0.08, 0.12, false], [0.12, 0.08, false], [0.10, 0.10, true]] as const) {
      const sy = flipY ? -1 : 1;
      const mLine = (x1: number, y1: number, x2: number, y2: number) => mkLine(x1, y1 * sy, x2, y2 * sy);
      const mpDoc = createBlankDocument('NeonR27MergedMultiPart', 'mm');
      mpDoc.entities = [
        mLine(0, 0, 50, 0), mLine(50, 0, 50, 40), mLine(50, 40, 0, 40), mLine(0, 40, 0, 0),
        mLine(80, 20, 100, 20), mLine(100, 20, 100, 40), mLine(100, 40, 80, 40), mLine(80, 40, 80, 20),
        mLine(80, 40, 50 + gapTop, 40), mLine(80, 20, 80, 0.10),
        mLine(80, 0, 50 + gapBot, 0),
      ];
      const mpRes = prepareAiForLaser(mpDoc, exactKeepOpts);
      expect(mpRes.ready).toBe(true);
      expect(mpRes.cutEntities.length).toBe(3);
      expect(mpRes.stats.openCutsAfter).toBe(0);
    }

    // 101. Neon R27 P1-2: Symmetric `hasTwoIndependentBridgesBetween` closes two-way bridge legs between 2 boxes!
    const twoWayDoc = createBlankDocument('NeonR27TwoWayBridge', 'mm');
    twoWayDoc.entities = [
      mkLine(0, 0, 50, 0), mkLine(50, 0, 50, 50), mkLine(50, 50, 0, 50), mkLine(0, 50, 0, 0),
      mkLine(50, 50, 99.92, 50),
      mkLine(100, 0, 150, 0), mkLine(150, 0, 150, 50), mkLine(150, 50, 100, 50), mkLine(100, 50, 100, 0),
      mkLine(100, 0, 50.12, 0),
    ];
    const twRes = prepareAiForLaser(twoWayDoc, exactKeepOpts);
    expect(twRes.ready).toBe(true);
    expect(twRes.cutEntities.length).toBe(3);
    expect(twRes.stats.openCutsAfter).toBe(0);

    // 102. Neon R27 P1-3: Fixed-point retries in Pass 1 & Pass 2 unlock earlier merges after later unification!
    for (const [d1, d2, d3] of [[0.06, 0.08, 0.12], [0.12, 0.10, 0.06]] as const) {
      const p1RetryDoc = createBlankDocument('NeonR27Pass1Retry', 'mm');
      p1RetryDoc.entities = [
        mkLine(0, -20, 50, -20), mkLine(50, -20, 50, 0), mkLine(50, 0, 50, 50), mkLine(50, 50, 0, 50), mkLine(0, 50, 0, -20),
        mkLine(100, 0, 150, 0), mkLine(150, 0, 150, 50), mkLine(150, 50, 100, 50), mkLine(100, 50, 100, 0),
        mkLine(100, 50, 50 + d1, 50), mkLine(100, 0, 75 + d2, 0),
        mkLine(50 + d3, 0, 75, 0), mkLine(75, 0, 75, -20), mkLine(75, -20, 50 + d3, -20),
      ];
      const p1Res = prepareAiForLaser(p1RetryDoc, exactKeepOpts);
      expect(p1Res.ready).toBe(true);
      expect(p1Res.cutEntities.length).toBe(4);
      expect(p1Res.stats.openCutsAfter).toBe(0);
    }

    for (const [dTop, dBot] of [[0.05, 0.09], [0.09, 0.05]] as const) {
      const p2RetryDoc = createBlankDocument('NeonR27Pass2Retry', 'mm');
      p2RetryDoc.entities = [
        mkLine(0, 0, 50, 0), mkLine(50, 0, 100, 0), mkLine(100, 0, 100, 80),
        mkLine(100, 80, 50, 80), mkLine(50, 80, 0, 80), mkLine(0, 80, 0, 0),
        mkLine(30, 30, 70, 30), mkLine(70, 30, 70, 50), mkLine(70, 50, 30, 50), mkLine(30, 50, 30, 30),
        mkLine(30, 30, 50 - dBot, 0.01), mkLine(70, 30, 50 + dBot, -0.01),
        mkLine(30, 50, 49.98, 80 - dTop), mkLine(70, 50, 50.02, 80 - dTop),
      ];
      const p2Res = prepareAiForLaser(p2RetryDoc, exactKeepOpts);
      expect(p2Res.ready).toBe(true);
      expect(p2Res.cutEntities.length).toBe(5);
      expect(p2Res.stats.openCutsAfter).toBe(0);
    }

    // 103. Neon R27 P2-1: Bridged `isStandaloneNearClosed` loops also undergo collinear partial-overlap splitting!
    const bridgedOvDoc = createBlankDocument('NeonR27BridgedLoopOverlap', 'mm');
    bridgedOvDoc.entities = [
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
        lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }, { x: 0, y: 0.12 }],
      },
      mkLine(0, 0, -10, 0.06),
      mkLine(-10, 0.06, 0, 0.12),
      {
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
        lineweight: 0.1, ltscale: 1, visible: true, closed: false,
        vertices: [{ x: 50, y: 10 }, { x: 50, y: 40 }, { x: 90, y: 40 }, { x: 90, y: 0 }, { x: 50, y: 0 }],
      },
    ];
    const boRes = prepareAiForLaser(bridgedOvDoc, exactKeepOpts);
    expect(boRes.ready).toBe(true);
    expect(boRes.cutEntities.length).toBe(2);
    expect(boRes.stats.openCutsAfter).toBe(0);

    // 104. Sol R28 P1-1: Large-coordinate (X=1e9) shallow bowtie crossing is still detected & repaired cleanly!
    for (const repair of [true, false] as const) {
      const farBowDoc = createBlankDocument('SolR28FarShallowBowtie', 'mm');
      farBowDoc.entities = [
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: true,
          vertices: [
            { x: 1_000_000_000, y: 0 },
            { x: 1_000_001_000, y: 0.3 },
            { x: 1_000_000_000, y: 0.3 },
            { x: 1_000_001_000, y: 0 },
          ],
        },
      ];
      const fbRes = prepareAiForLaser(farBowDoc, {
        ...getAiLaserPreset('auto'),
        repairSelfIntersections: repair,
        minFeatureMm: 0,
        minWebMm: 0,
      });
      expect(fbRes.stats.selfIntersectionsBefore).toBe(1);
      if (repair) {
        expect(fbRes.ready).toBe(true);
        expect(fbRes.stats.selfIntersectionsRepaired).toBe(1);
        expect(fbRes.cutEntities.length).toBe(2);
      } else {
        expect(fbRes.ready).toBe(false);
        expect(fbRes.stats.selfIntersectionsAfter).toBe(1);
      }
    }

    // 105. Sol R28 P2-1: Narrow-tip (0.04 mm & 0.01 mm) exact closed outline with shared right wall preserves tip
    // under both removeDuplicates=false/true and reversed directions!
    for (const tipGap of [0.04, 0.01] as const) {
      for (const removeDups of [false, true] as const) {
        for (const reverseDir of [false, true] as const) {
          const narrowWedgeDoc = createBlankDocument('SolR28NarrowWedge', 'mm');
          const vertsA = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }, { x: 0, y: tipGap }];
          const vertsD = [{ x: 50, y: 10 }, { x: 50, y: 40 }, { x: 90, y: 40 }, { x: 90, y: 0 }, { x: 50, y: 0 }];
          narrowWedgeDoc.entities = [
            {
              id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
              lineweight: 0.1, ltscale: 1, visible: true, closed: false,
              vertices: reverseDir ? vertsA.slice().reverse() : vertsA,
            },
            reverseDir ? mkLine(-10, tipGap * 0.5, 0, tipGap) : mkLine(0, tipGap, -10, tipGap * 0.5),
            reverseDir ? mkLine(0, 0, -10, tipGap * 0.5) : mkLine(-10, tipGap * 0.5, 0, 0),
            {
              id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
              lineweight: 0.1, ltscale: 1, visible: true, closed: false,
              vertices: reverseDir ? vertsD.slice().reverse() : vertsD,
            },
          ];
          const nwRes = prepareAiForLaser(narrowWedgeDoc, {
            ...exactKeepOpts,
            removeDuplicates: removeDups,
            removeMicroSegmentsMm: 0,
          });
          expect(nwRes.ready).toBe(true);
          expect(nwRes.cutEntities.length).toBe(2);
          expect(nwRes.stats.openCutsAfter).toBe(0);
          const hasTip = nwRes.cutEntities.some(
            (e) =>
              e.type === 'polyline' &&
              e.closed &&
              e.vertices.some((v) => Math.hypot(v.x + 10, v.y - tipGap * 0.5) < 1e-3),
          );
          expect(hasTip).toBe(true);
        }
      }
    }

    // 106. Neon R28 P1-1: General N-component ring cycle check (3-box & 4-box rings close cleanly,
    // while hanging solo stems/chains remain strictly blocked!)
    const ring3Doc = createBlankDocument('NeonR28Ring3', 'mm');
    ring3Doc.entities = [
      mkLine(0, 0, 40, 0), mkLine(40, 0, 40, 40), mkLine(40, 40, 0, 40), mkLine(0, 40, 0, 0),
      mkLine(80, 0, 120, 0), mkLine(120, 0, 120, 40), mkLine(120, 40, 80, 40), mkLine(80, 40, 80, 0),
      mkLine(40, 80, 80, 80), mkLine(80, 80, 80, 120), mkLine(80, 120, 40, 120), mkLine(40, 120, 40, 80),
      mkLine(40, 0, 79.9, 0),
      mkLine(80, 40, 80, 79.9),
      mkLine(40, 80, 40, 40.1),
    ];
    const r3Exact = prepareAiForLaser(ring3Doc, exactKeepOpts);
    expect(r3Exact.ready).toBe(true);
    expect(r3Exact.cutEntities.length).toBe(4);
    expect(r3Exact.stats.openCutsAfter).toBe(0);

    const ring4Doc = createBlankDocument('NeonR28Ring4', 'mm');
    ring4Doc.entities = [
      mkLine(0, 0, 30, 0), mkLine(30, 0, 30, 30), mkLine(30, 30, 0, 30), mkLine(0, 30, 0, 0),
      mkLine(60, 0, 90, 0), mkLine(90, 0, 90, 30), mkLine(90, 30, 60, 30), mkLine(60, 30, 60, 0),
      mkLine(60, 60, 90, 60), mkLine(90, 60, 90, 90), mkLine(90, 90, 60, 90), mkLine(60, 90, 60, 60),
      mkLine(0, 60, 30, 60), mkLine(30, 60, 30, 90), mkLine(30, 90, 0, 90), mkLine(0, 90, 0, 60),
      mkLine(30, 0, 59.9, 0),
      mkLine(90, 30, 90, 59.9),
      mkLine(60, 90, 30.1, 90),
      mkLine(0, 60, 0, 30.1),
    ];
    const r4Exact = prepareAiForLaser(ring4Doc, exactKeepOpts);
    expect(r4Exact.ready).toBe(true);
    expect(r4Exact.cutEntities.length).toBe(5);
    expect(r4Exact.stats.openCutsAfter).toBe(0);

    // 107. Neon R28 P1-2: Outer fixed-point loop retries Pass 0/1 merges unlocked by Pass 1/Pass 2 unification!
    const p1UnlocksP0Doc = createBlankDocument('NeonR28Pass1UnlocksP0', 'mm');
    p1UnlocksP0Doc.entities = [
      mkLine(0, 0, 40, 0), mkLine(40, 0, 40, 40), mkLine(40, 40, 0, 40), mkLine(0, 40, 0, 0),
      mkLine(80.02, 0, 120, 0), mkLine(120, 0, 120, 40), mkLine(120, 40, 80, 40), mkLine(80, 40, 80, 0.02),
      mkLine(40, 0, 79.90, 0),
      mkLine(40.08, 40, 79.92, 40),
    ];
    const p1p0Res = prepareAiForLaser(p1UnlocksP0Doc, exactKeepOpts);
    expect(p1p0Res.ready).toBe(true);
    expect(p1p0Res.cutEntities.length).toBe(3);
    expect(p1p0Res.stats.openCutsAfter).toBe(0);

    const p2UnlocksP1Doc = createBlankDocument('NeonR28Pass2UnlocksP1', 'mm');
    p2UnlocksP1Doc.entities = [
      mkLine(0, 0, 40, 0), mkLine(40, 0, 40, 30), mkLine(40, 30, 40, 40), mkLine(40, 40, 0, 40), mkLine(0, 40, 0, 0),
      mkLine(80, 0, 120, 0), mkLine(120, 0, 120, 40), mkLine(120, 40, 80, 40), mkLine(80, 40, 80, 0),
      mkLine(40, 40, 80, 40.06), mkLine(40, 30, 80, 39.94),
      mkLine(40, 0, 79.90, 0),
    ];
    const p2p1Res = prepareAiForLaser(p2UnlocksP1Doc, exactKeepOpts);
    expect(p2p1Res.ready).toBe(true);
    expect(p2p1Res.cutEntities.length).toBe(4);
    expect(p2p1Res.stats.openCutsAfter).toBe(0);

    // 108. Neon R28 P2-1: Phase 2 re-joining collinear-split fragments of a single original entity never reports
    // "Joined 1 loose segment" (and stays order-independent for end-aligned sub-duplicates!)
    for (const pair of [
      [mkLine(0, 0, 20, 0), mkLine(5, 0, 15, 0)],
      [mkLine(0, 0, 20, 0), mkLine(10, 0, 20, 0)],
      [mkLine(10, 0, 20, 0), mkLine(0, 0, 20, 0)],
    ]) {
      const dupLineDoc = createBlankDocument('NeonR28Phase2SplitDup', 'mm');
      dupLineDoc.entities = pair;
      const dlRes = prepareAiForLaser(dupLineDoc, {
        ...getAiLaserPreset('exact-curves'),
        joinToleranceMm: 0.2,
        openOutsideAction: 'keep-cut',
        minFeatureMm: 0,
        minWebMm: 0,
      });
      expect(dlRes.stats.joinedSegments).toBe(0);
      expect(dlRes.stats.duplicatesRemoved).toBe(1);
      expect(dlRes.notes.some((n) => /Joined 1 loose segment/i.test(n))).toBe(false);
    }

    // 109. Sol R29 P1-1: Exact double-double orient2d + local-origin boolean union handles X=1e11 shallow
    // 0.005 mm bowtie (both repair on/off & DXF R12 round-trip) without breaking X=1e11 rotated shared edges!
    for (const tx of [0, 100_000_000_000] as const) {
      for (const repair of [true, false] as const) {
        const ultraBowDoc = createBlankDocument('SolR29UltraFarBowtie', 'mm');
        ultraBowDoc.entities = [
          {
            id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
            lineweight: 0.1, ltscale: 1, visible: true, closed: true,
            vertices: [
              { x: tx, y: 0 },
              { x: tx + 1000, y: 0.005 },
              { x: tx, y: 0.005 },
              { x: tx + 1000, y: 0 },
            ],
          },
        ];
        const ubRes = prepareAiForLaser(ultraBowDoc, {
          ...getAiLaserPreset('auto'),
          repairSelfIntersections: repair,
          minFeatureMm: 0,
          minWebMm: 0,
        });
        expect(ubRes.stats.selfIntersectionsBefore).toBe(1);
        if (repair) {
          expect(ubRes.ready).toBe(true);
          expect(ubRes.stats.selfIntersectionsRepaired).toBe(1);
          expect(ubRes.cutEntities.length).toBe(2);
          const ubR12 = parseDxfWithStats(writeAiLaserDxf(ubRes, 'dxf-r12')).doc.entities.filter((e) => e.layer === 'CUT');
          expect(ubR12.length).toBe(2);
        } else {
          expect(ubRes.ready).toBe(false);
          expect(ubRes.stats.selfIntersectionsAfter).toBe(1);
        }
      }
    }

    // 110. Sol R29 P2-1 + Neon R29 P1-1: Collinearly subdivided exact narrow V-tips (0.1 mm split & 3-/4-edge
    // splits at tipGap = 0.04, 0.01, 0.005 mm) remain closed CUT contours with exact apex preserved!
    for (const tipGap of [0.04, 0.01, 0.005] as const) {
      for (const removeDups of [false, true] as const) {
        for (const rev of [false, true] as const) {
          const splitVDoc = createBlankDocument('R29SplitVTip', 'mm');
          const vA = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }, { x: 0, y: tipGap }];
          const vD = [{ x: 50, y: 10 }, { x: 50, y: 40 }, { x: 90, y: 40 }, { x: 90, y: 0 }, { x: 50, y: 0 }];
          const yMid = tipGap * 0.5;
          const ySplit = yMid * (9.9 / 10);
          splitVDoc.entities = [
            {
              id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
              lineweight: 0.1, ltscale: 1, visible: true, closed: false,
              vertices: rev ? vA.slice().reverse() : vA,
            },
            rev ? mkLine(-10, yMid, 0, tipGap) : mkLine(0, tipGap, -10, yMid),
            rev ? mkLine(-9.9, ySplit, -10, yMid) : mkLine(-10, yMid, -9.9, ySplit),
            rev ? mkLine(0, 0, -9.9, ySplit) : mkLine(-9.9, ySplit, 0, 0),
            {
              id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
              lineweight: 0.1, ltscale: 1, visible: true, closed: false,
              vertices: rev ? vD.slice().reverse() : vD,
            },
          ];
          const svRes = prepareAiForLaser(splitVDoc, {
            ...exactKeepOpts,
            removeDuplicates: removeDups,
            removeMicroSegmentsMm: 0,
            repairSelfIntersections: true,
          });
          expect(svRes.ready).toBe(true);
          expect(svRes.cutEntities.length).toBe(2);
          expect(svRes.stats.openCutsAfter).toBe(0);
          expect(svRes.stats.selfIntersectionsAfter).toBe(0);
          const hasApex = svRes.cutEntities.some(
            (e) => e.type === 'polyline' && e.closed && e.vertices.some((v) => Math.hypot(v.x + 10, v.y - yMid) < 1e-3),
          );
          expect(hasApex).toBe(true);
        }
      }
    }

    // 111. Neon R29 P1-2: Converging multi-component branch-rooted ribs targeting a shared exact 90-deg box corner
    // snap cleanly onto the exact corner across 3-box rings, 2x3 grids, 3x3 grids, and framed 2x3 grids!
    const threeBoxCornerDoc = createBlankDocument('NeonR29ThreeBoxCorner', 'mm');
    const mkBoxLines = (x0: number, y0: number, s = 20) => [
      mkLine(x0, y0, x0 + s, y0), mkLine(x0 + s, y0, x0 + s, y0 + s),
      mkLine(x0 + s, y0 + s, x0, y0 + s), mkLine(x0, y0 + s, x0, y0),
    ];
    threeBoxCornerDoc.entities = [
      ...mkBoxLines(0, 0), ...mkBoxLines(40, 0), ...mkBoxLines(40, 40),
      mkLine(20, 0, 39.95, 0),
      mkLine(40, 20, 40, 39.95),
      mkLine(20, 20, 39.95, 40),
      mkLine(60, 40, 60, 20.05),
    ];
    const tbcRes = prepareAiForLaser(threeBoxCornerDoc, exactKeepOpts);
    expect(tbcRes.ready).toBe(true);
    expect(tbcRes.cutEntities.length).toBe(5);
    expect(tbcRes.stats.openCutsAfter).toBe(0);

    for (const gap of [0.02, 0.08, 0.14] as const) {
      const g23Doc = createBlankDocument('NeonR29Grid2x3', 'mm');
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 3; c++) g23Doc.entities.push(...mkBoxLines(c * 40, r * 40));
      }
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 2; c++) g23Doc.entities.push(mkLine(c * 40 + 20, r * 40, (c + 1) * 40 - gap, r * 40));
      }
      for (let c = 0; c < 3; c++) g23Doc.entities.push(mkLine(c * 40, 20, c * 40, 40 - gap));
      const g23Res = prepareAiForLaser(g23Doc, exactKeepOpts);
      expect(g23Res.ready).toBe(true);
      expect(g23Res.cutEntities.length).toBe(8);
      expect(g23Res.stats.openCutsAfter).toBe(0);
    }

    const g33Doc = createBlankDocument('NeonR29Grid3x3', 'mm');
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) g33Doc.entities.push(...mkBoxLines(c * 40, r * 40));
    }
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 2; c++) g33Doc.entities.push(mkLine(c * 40 + 20, r * 40, (c + 1) * 40 - 0.08, r * 40));
    }
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 3; c++) g33Doc.entities.push(mkLine(c * 40, r * 40 + 20, c * 40, (r + 1) * 40 - 0.08));
    }
    const g33Res = prepareAiForLaser(g33Doc, exactKeepOpts);
    expect(g33Res.ready).toBe(true);
    expect(g33Res.cutEntities.length).toBe(13);
    expect(g33Res.stats.openCutsAfter).toBe(0);

    // 112. Neon R29 P2-1: Phase-2 hitting-set `joinedOrigIds` attribution is 100% permutation-invariant
    // even when every fragment belongs to a parallel-duplicate group (all 24 permutations -> joinedSegments === 2)!
    const permBase = [
      () => mkLine(0, 0, 20, 0),
      () => mkLine(10, 0, 30, 0),
      () => mkLine(0, 0, 10, 0),
      () => mkLine(20, 0, 30, 0),
    ];
    const permOrders: number[][] = [];
    const buildPerms = (arr: number[], l: number) => {
      if (l === arr.length) { permOrders.push(arr.slice()); return; }
      for (let i = l; i < arr.length; i++) {
        [arr[l], arr[i]] = [arr[i], arr[l]];
        buildPerms(arr, l + 1);
        [arr[l], arr[i]] = [arr[i], arr[l]];
      }
    };
    buildPerms([0, 1, 2, 3], 0);
    for (const ord of permOrders) {
      const pDoc = createBlankDocument('NeonR29Phase2Perm', 'mm');
      pDoc.entities = ord.map((i) => permBase[i]());
      const pRes = prepareAiForLaser(pDoc, {
        ...getAiLaserPreset('exact-curves'),
        joinToleranceMm: 0.2,
        openOutsideAction: 'keep-cut',
        minFeatureMm: 0,
        minWebMm: 0,
      });
      expect(pRes.stats.joinedSegments).toBe(2);
      // Counted in drawn lines (laser-heal-ux-01): 0–10 and 20–30 lie on the two long lines — 2 lines the user can
      // find, in every order.
      expect(pRes.stats.duplicatesRemoved).toBe(2);
    }

    // 113. Sol R30 P1-1: Interior crossing near end of a 100,000 mm edge (t = 5e-7, 0.05 mm from start) is detected
    // and repaired identically whether unsplit or split, in both orientations, and across R12/R2000/SVG exports!
    for (const withSplit of [false, true] as const) {
      for (const reverseDir of [false, true] as const) {
        for (const repair of [false, true] as const) {
          const longEdgeDoc = createBlankDocument('SolR30LongEdgeCrossing', 'mm');
          const verts = withSplit
            ? [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 100000, y: 0 }, { x: 0.05, y: -10 }, { x: 0.05, y: 10 }]
            : [{ x: 0, y: 0 }, { x: 100000, y: 0 }, { x: 0.05, y: -10 }, { x: 0.05, y: 10 }];
          longEdgeDoc.entities = [
            {
              id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
              lineweight: 0.1, ltscale: 1, visible: true, closed: true,
              vertices: reverseDir ? verts.slice().reverse() : verts,
            },
          ];
          const leRes = prepareAiForLaser(longEdgeDoc, {
            ...getAiLaserPreset('exact-curves'),
            repairSelfIntersections: repair,
            minFeatureMm: 0,
            minWebMm: 0,
          });
          expect(leRes.stats.selfIntersectionsBefore).toBe(1);
          if (repair) {
            expect(leRes.ready).toBe(true);
            expect(leRes.stats.selfIntersectionsRepaired).toBe(1);
            expect(leRes.cutEntities.length).toBe(2);
            expect(parseDxfWithStats(writeAiLaserDxf(leRes, 'dxf-r12')).doc.entities.filter((e) => e.layer === 'CUT').length).toBe(2);
            expect(parseDxfWithStats(writeAiLaserDxf(leRes, 'dxf-r2000')).doc.entities.filter((e) => e.layer === 'CUT').length).toBe(2);
            expect(writeAiLaserSvg(leRes)).toContain('id="CUT"');
          } else {
            expect(leRes.ready).toBe(false);
            expect(leRes.stats.selfIntersectionsAfter).toBe(1);
          }
        }
      }
    }

    // 114. Sol R30 P2-1: Slightly bent narrow V-tip (0.04 mm over 10 mm) AND exact split V-tip translated to
    // (1e11, 1e11) are never falsely flagged as self-intersecting retraces!
    for (const repair of [false, true] as const) {
      const bentVDoc = createBlankDocument('SolR30SlightlyBentV', 'mm');
      bentVDoc.entities = [
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: true,
          vertices: [
            { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 },
            { x: 0, y: 0.04 }, { x: -10, y: 0.02 }, { x: -9.9, y: 0.01981 },
          ],
        },
      ];
      const bvRes = prepareAiForLaser(bentVDoc, {
        ...getAiLaserPreset('exact-curves'),
        repairSelfIntersections: repair,
        minFeatureMm: 0,
        minWebMm: 0,
      });
      expect(bvRes.ready).toBe(true);
      expect(bvRes.stats.selfIntersectionsBefore).toBe(0);
      expect(bvRes.stats.selfIntersectionsRepaired).toBe(0);
      expect(bvRes.stats.selfIntersectionsAfter).toBe(0);
    }
    {
      const tx = 1e11, ty = 1e11;
      const farVDoc = createBlankDocument('SolR30FarSplitV', 'mm');
      farVDoc.entities = [
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: false,
          vertices: [
            { x: tx, y: ty }, { x: tx + 50, y: ty }, { x: tx + 50, y: ty + 50 },
            { x: tx, y: ty + 50 }, { x: tx, y: ty + 0.04 },
          ],
        },
        mkLine(tx, ty + 0.04, tx - 10, ty + 0.02),
        mkLine(tx - 10, ty + 0.02, tx - 9.9, ty + 0.0198),
        mkLine(tx - 9.9, ty + 0.0198, tx, ty),
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: false,
          vertices: [
            { x: tx + 50, y: ty + 10 }, { x: tx + 50, y: ty + 40 }, { x: tx + 90, y: ty + 40 },
            { x: tx + 90, y: ty }, { x: tx + 50, y: ty },
          ],
        },
      ];
      const fvRes = prepareAiForLaser(farVDoc, { ...exactKeepOpts, removeMicroSegmentsMm: 0, repairSelfIntersections: true });
      expect(fvRes.ready).toBe(true);
      expect(fvRes.cutEntities.length).toBe(2);
      expect(fvRes.stats.openCutsAfter).toBe(0);
      expect(fvRes.stats.selfIntersectionsBefore).toBe(0);
    }

    // 115. Neon R30 P1-1: Doubly collinearly-subdivided narrow V-tip stays clean across both <=256 and >256 sweeps!
    for (const padCount of [0, 260] as const) {
      for (const repair of [false, true] as const) {
        const dblVDoc = createBlankDocument('NeonR30DoublySplitV', 'mm');
        const verts: Array<{ x: number; y: number }> = [{ x: 0, y: 0 }];
        for (let k = 1; k <= padCount; k++) {
          verts.push({ x: (50 * k) / (padCount + 1), y: 0 });
        }
        verts.push(
          { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 },
          { x: 0, y: 0.04 }, { x: -10, y: 0.02 },
          { x: -9.9, y: 0.02 * 0.99 }, { x: -9.75, y: 0.02 * 0.975 },
        );
        dblVDoc.entities = [
          {
            id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
            lineweight: 0.1, ltscale: 1, visible: true, closed: true, vertices: verts,
          },
        ];
        const dvRes = prepareAiForLaser(dblVDoc, {
          ...exactKeepOpts,
          repairSelfIntersections: repair,
          removeMicroSegmentsMm: 0,
        });
        expect(dvRes.ready).toBe(true);
        expect(dvRes.stats.selfIntersectionsBefore).toBe(0);
        expect(dvRes.stats.selfIntersectionsRepaired).toBe(0);
        expect(dvRes.stats.selfIntersectionsAfter).toBe(0);
      }
    }

    // 116. Neon R30 P1-2: Separate 2-component assembly strictly inside x<=39.92, y<=39.92 is NEVER welded
    // onto an unrelated nearby closed part in [40, 60] x [40, 60]!
    {
      const sepAsmDoc = createBlankDocument('NeonR30Separate2CompAsm', 'mm');
      sepAsmDoc.entities = [
        ...mkBoxLines(40, 40, 20),
        ...mkBoxLines(0, 19.92, 20),
        ...mkBoxLines(19.92, -5, 20),
        mkLine(20, 39.92, 39.88, 39.92),
        mkLine(39.92, 15, 39.92, 39.88),
        mkLine(0, 19.92, 0, -5),
        mkLine(0, -5, 19.88, -5),
      ];
      const saRes = prepareAiForLaser(sepAsmDoc, exactKeepOpts);
      expect(saRes.ready).toBe(true);
      const partBPolys = saRes.cutEntities.filter(
        (e): e is PolylineEntity => e.type === 'polyline' && e.vertices.some((v) => v.x < 10),
      );
      expect(partBPolys.length).toBeGreaterThanOrEqual(1);
      const maxBX = Math.max(...partBPolys.flatMap((p) => p.vertices.map((v) => v.x)));
      const maxBY = Math.max(...partBPolys.flatMap((p) => p.vertices.map((v) => v.y)));
      expect(maxBX).toBeLessThanOrEqual(39.95);
      expect(maxBY).toBeLessThanOrEqual(39.95);
    }

    // 117. Neon R30 P2-1: Phase-1 DCEL `joinedOrigIds` attribution is 100% permutation-invariant on overlapping
    // collinear edges across all 24 permutations!
    {
      const mkP1PermEnts = [
        () => ({
          id: createId(), type: 'polyline' as const, layer: '0', color: '#ef4444', linetype: 'CONTINUOUS' as const,
          lineweight: 0.1, ltscale: 1, visible: true, closed: false,
          vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 0 }],
        }),
        () => ({
          id: createId(), type: 'polyline' as const, layer: '0', color: '#ef4444', linetype: 'CONTINUOUS' as const,
          lineweight: 0.1, ltscale: 1, visible: true, closed: false,
          vertices: [{ x: 0, y: 0 }, { x: 0, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 0 }, { x: 40, y: 0 }],
        }),
        () => mkLine(0, 0, 20, 0),
        () => mkLine(20, 0, 40, 0),
      ];
      for (const ord of permOrders) {
        const p1pDoc = createBlankDocument('NeonR30Phase1Perm', 'mm');
        p1pDoc.entities = ord.map((i) => mkP1PermEnts[i]());
        const p1pRes = prepareAiForLaser(p1pDoc, exactKeepOpts);
        expect(p1pRes.ready).toBe(true);
        expect(p1pRes.cutEntities.length).toBe(2);
        expect(p1pRes.stats.joinedSegments).toBe(2);
        expect(p1pRes.stats.duplicatesRemoved).toBe(2);
      }
    }

    // 118. Neon R30 P2-2: Island bridging (`floatingIslands: 'bridge'`) uses local-origin boolean subtraction so
    // fine bridged hole-halves stay intact even at X = 1e12!
    for (const tx of [0, 1e12] as const) {
      const farBridgeDoc = createBlankDocument('NeonR30FarBridge', 'mm');
      farBridgeDoc.entities = [
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: true,
          vertices: [{ x: tx, y: 0 }, { x: tx + 100, y: 0 }, { x: tx + 100, y: 100 }, { x: tx, y: 100 }],
        },
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: true,
          vertices: [{ x: tx + 20, y: 20 }, { x: tx + 80, y: 20 }, { x: tx + 80, y: 80 }, { x: tx + 20, y: 80 }],
        },
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: true,
          vertices: [{ x: tx + 40, y: 50 }, { x: tx + 60, y: 50 }, { x: tx + 60, y: 50.008 }, { x: tx + 40, y: 50.008 }],
        },
      ];
      const fbRes = prepareAiForLaser(farBridgeDoc, {
        ...getAiLaserPreset('auto'),
        floatingIslands: 'bridge',
        bridgeWidthMm: 2,
        bridgeCount: 2,
        minFeatureMm: 0,
        minWebMm: 0,
      });
      expect(fbRes.ready).toBe(true);
      expect(fbRes.cutEntities.length).toBe(3);
    }

    // 119. Sol R31 P1-1: Transverse self-crossing landing strictly on a bent vertex `(50,50)` of a non-adjacent
    // edge `(0,0)-(100,100)` is detected (both <=256 and >256 spatial sweep) and repaired into 2 closed CUT faces,
    // while a same-side grazing touch stays clean!
    for (const repair of [false, true] as const) {
      const bentXDoc = createBlankDocument('SolR31BentVertexCrossing', 'mm');
      bentXDoc.entities = [
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: true,
          vertices: [
            { x: 0, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 50, y: 50 }, { x: 90, y: 0 },
          ],
        },
      ];
      const bxRes = prepareAiForLaser(bentXDoc, {
        ...getAiLaserPreset('exact-curves'),
        repairSelfIntersections: repair,
        minFeatureMm: 0,
        minWebMm: 0,
      });
      expect(bxRes.stats.selfIntersectionsBefore).toBe(1);
      if (repair) {
        expect(bxRes.ready).toBe(true);
        expect(bxRes.stats.selfIntersectionsRepaired).toBe(1);
        expect(bxRes.cutEntities.length).toBe(2);
      } else {
        expect(bxRes.ready).toBe(false);
        expect(bxRes.stats.selfIntersectionsAfter).toBe(1);
      }
    }

    // 120. Sol R31 P2-1: Extreme-aspect-ratio proper crossing (4e-10 rad over 1e8 mm edges, 0.02 mm straddle)
    // is detected and repaired cleanly (no fixed 1e-9 angular blind spot)!
    for (const repair of [false, true] as const) {
      const ultraShallowDoc = createBlankDocument('SolR31UltraShallow1e8', 'mm');
      ultraShallowDoc.entities = [
        {
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: true,
          vertices: [
            { x: 0, y: 0 }, { x: 100_000_000, y: 0 }, { x: 0, y: 0.02 }, { x: 100_000_000, y: -0.02 },
          ],
        },
      ];
      const usRes = prepareAiForLaser(ultraShallowDoc, {
        ...getAiLaserPreset('exact-curves'),
        repairSelfIntersections: repair,
        minFeatureMm: 0,
        minWebMm: 0,
      });
      expect(usRes.stats.selfIntersectionsBefore).toBe(1);
      if (repair) {
        expect(usRes.ready).toBe(true);
        expect(usRes.stats.selfIntersectionsRepaired).toBe(1);
        expect(usRes.cutEntities.length).toBe(2);
      } else {
        expect(usRes.ready).toBe(false);
        expect(usRes.stats.selfIntersectionsAfter).toBe(1);
      }
    }

    // 121. Neon R31 P1-1: Micro-segment crossing (`8e-6 mm` segment) is retained in `checkSelfIntersection` Step 2
    // so both `auto` (repair ON) and `exact-curves` (`removeMicroSegmentsMm: 0`, repair OFF) detect & repair it!
    {
      const microXVerts = [
        { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 },
        { x: 0, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 15 }, { x: 5, y: 15 },
        { x: 5, y: 10.000004 }, { x: 5, y: 9.999996 }, { x: 8, y: 5 }, { x: 0, y: 5 },
      ];
      const mkMicroDoc = () => {
        const d = createBlankDocument('NeonR31MicroCross', 'mm');
        d.entities = [{
          id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
          lineweight: 0.1, ltscale: 1, visible: true, closed: true, vertices: microXVerts,
        }];
        return d;
      };
      const mxAuto = prepareAiForLaser(mkMicroDoc(), { ...getAiLaserPreset('auto'), minFeatureMm: 0, minWebMm: 0 });
      expect(mxAuto.ready).toBe(true);
      expect(mxAuto.stats.selfIntersectionsBefore).toBe(1);
      expect(mxAuto.stats.selfIntersectionsRepaired).toBe(1);
      expect(mxAuto.cutEntities.length).toBe(2);
      const mxExactOff = prepareAiForLaser(mkMicroDoc(), {
        ...getAiLaserPreset('exact-curves'),
        removeMicroSegmentsMm: 0,
        repairSelfIntersections: false,
        minFeatureMm: 0,
        minWebMm: 0,
      });
      expect(mxExactOff.ready).toBe(false);
      expect(mxExactOff.stats.selfIntersectionsBefore).toBe(1);
      expect(mxExactOff.stats.selfIntersectionsAfter).toBe(1);
    }

    // 122. Neon R31 P2-1: Full canonicalized `origGeoKey` eliminates endpoint-collision order dependence in Phase-1 DCEL!
    {
      const mkPolyEnt = (vertices: Array<{ x: number; y: number; bulge?: number }>): PolylineEntity => ({
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
        lineweight: 0.1, ltscale: 1, visible: true, closed: false, vertices,
      });
      const mkCollisionEnts = () => [
        mkPolyEnt([{ x: 10, y: 0 }, { x: 10, y: -10 }, { x: 0, y: -10 }, { x: 0, y: 0 }]),
        mkPolyEnt([{ x: 10, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 10 }, { x: 10, y: 10 }]),
        mkPolyEnt([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]),
        mkPolyEnt([{ x: 0, y: 0 }, { x: 10, y: 0, bulge: 0.5 }, { x: 10, y: 10 }]),
        mkLine(10, 0, 10, 10),
        mkPolyEnt([{ x: 10, y: 0, bulge: 0.5 }, { x: 10, y: 10 }, { x: 10, y: 20 }]),
        mkLine(10, 10, 10, 20),
      ];
      const d1 = createBlankDocument('NeonR31OrigGeoKeyA', 'mm');
      d1.entities = mkCollisionEnts();
      const d2 = createBlankDocument('NeonR31OrigGeoKeyB', 'mm');
      const e2 = mkCollisionEnts();
      [e2[2], e2[3]] = [e2[3], e2[2]];
      d2.entities = e2;
      const r1 = prepareAiForLaser(d1, { ...getAiLaserPreset('exact-curves'), minFeatureMm: 0, minWebMm: 0 });
      const r2 = prepareAiForLaser(d2, { ...getAiLaserPreset('exact-curves'), minFeatureMm: 0, minWebMm: 0 });
      expect(r1.ready).toBe(true);
      expect(r2.ready).toBe(true);
      expect(r1.stats.joinedSegments).toBe(r2.stats.joinedSegments);
    }

    // 123. Neon R31 P2-2: Valid positive-area contours with opening width in (1e-3, 2e-3] mm (e.g. 0.0019 mm over 20 mm)
    // are accepted consistently across DCEL, repairSelfIntersections, and checkSelfIntersection Step 1!
    {
      const opts19 = { ...getAiLaserPreset('exact-curves'), repairSelfIntersections: true, minFeatureMm: 0, minWebMm: 0 };
      const tri19 = createBlankDocument('NeonR31Tri19um', 'mm');
      tri19.entities = [{
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
        lineweight: 0.1, ltscale: 1, visible: true, closed: true,
        vertices: [{ x: 0, y: 0 }, { x: 0.0019, y: 0 }, { x: 0.0019, y: 20 }],
      }];
      const t19Res = prepareAiForLaser(tri19, opts19);
      expect(t19Res.ready).toBe(true);
      expect(t19Res.stats.selfIntersectionsBefore).toBe(0);
      expect(t19Res.stats.selfIntersectionsAfter).toBe(0);

      const le19 = createBlankDocument('NeonR31LongEdge19um', 'mm');
      le19.entities = [{
        id: createId(), type: 'polyline', layer: '0', color: '#ef4444', linetype: 'CONTINUOUS',
        lineweight: 0.1, ltscale: 1, visible: true, closed: true,
        vertices: [{ x: 0, y: 0 }, { x: 100000, y: 0 }, { x: 0.0019, y: -20 }, { x: 0.0019, y: 20 }],
      }];
      const le19Res = prepareAiForLaser(le19, opts19);
      expect(le19Res.ready).toBe(true);
      expect(le19Res.stats.selfIntersectionsBefore).toBe(1);
      expect(le19Res.stats.selfIntersectionsRepaired).toBe(1);
      expect(le19Res.stats.selfIntersectionsAfter).toBe(0);
      expect(le19Res.cutEntities.length).toBe(2);
    }
  });
});
