import { describe, expect, it } from 'vitest';
import {
  APP_LANGUAGES,
  BLANK_DRAWING_TEMPLATES,
  DRAWING_TEMPLATES,
  METRIC_DIM_STYLE_DEFAULTS,
  SAMPLE_DRAWING_TEMPLATES,
  applyAnnotationScale,
  createEmptyFloorPlanSheetMm,
  createFloorPlanSample,
  createMechanicalFlangeSample,
  createTemplateDocument,
  createWorkshopPartMm,
  formatTemplateSetupNotice,
  getActiveAnnotationScale,
  getAnnotativeScaleFactor,
  loadAppLanguage,
  makeBaseProps,
  setCurrentDimStyle,
  trUi,
  type CadEntity,
} from '@core/index';
import { checkDimLegibility } from '@core/dimLegibility';
import { commandOptionLabel } from '@core/commandDisplay';
import {
  createStartupDocument,
  isStartupBlankDrawing,
  isStartupSampleDrawing,
  normalizeStartupDrawing,
  readStartupPreferences,
  saveStartupPreferences,
} from '@core/startupPreferences';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { parseDwg } from '../dwg/reader';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { checkSheetFit, deserializeProject, exportDocumentToPdf, serializeProject } from '@export/index';

const PT_PER_MM = 72 / 25.4;

describe('drawingTemplates catalog & Empty Floor Plan Sheet (mm, 1:50)', () => {
  it('separates blank templates from sample drawings in one canonical catalog', () => {
    expect(BLANK_DRAWING_TEMPLATES.map((t) => t.id)).toEqual([
      'blank-mm',
      'blank-in',
      'floorplan-empty-mm',
      'workshop-part-mm',
    ]);
    expect(SAMPLE_DRAWING_TEMPLATES.map((t) => t.id)).toEqual([
      'floorplan',
      'flange',
    ]);
    expect(DRAWING_TEMPLATES.length).toBe(6);
    expect(BLANK_DRAWING_TEMPLATES.every((t) => t.group === 'blank')).toBe(true);
    expect(SAMPLE_DRAWING_TEMPLATES.every((t) => t.group === 'sample')).toBe(true);

    // Every template carries a short description mentioning its unit, scale, and purpose
    for (const tpl of DRAWING_TEMPLATES) {
      expect(tpl.description.trim().length, tpl.id).toBeGreaterThan(8);
      expect(tpl.description, tpl.id).toContain(tpl.units);
      expect(tpl.description, tpl.id).toContain(`1:${tpl.scale}`);
    }

    // Every blank template produces a genuinely empty drawing (0 entities)
    for (const tpl of BLANK_DRAWING_TEMPLATES) {
      const doc = createTemplateDocument(tpl.id, 'TestDoc');
      expect(doc.entities).toHaveLength(0);
      expect(getActiveAnnotationScale(doc)).toBe(tpl.scale);
    }
    // Every sample drawing contains demo geometry and reports its matching scale
    for (const tpl of SAMPLE_DRAWING_TEMPLATES) {
      const doc = createTemplateDocument(tpl.id);
      expect(doc.entities.length).toBeGreaterThan(0);
      expect(getActiveAnnotationScale(doc)).toBe(tpl.scale);
    }
  });

  it('creates an empty 1:50 mm floor plan sheet ready to draw walls, doors, text and dimensions', () => {
    const doc = createEmptyFloorPlanSheetMm('Plan1');
    expect(doc.entities).toHaveLength(0);
    expect(doc.settings.units).toBe('mm');
    expect(doc.settings.mlineWidth).toBe(150);
    expect(doc.settings.textHeight).toBe(180);
    expect(doc.settings.hatchScale).toBe(40);
    expect(doc.settings.gridSpacing).toBe(500);
    expect(doc.settings.snapSpacing).toBe(250);

    const layerNames = doc.layers.map((l) => l.name);
    expect(layerNames).toEqual(expect.arrayContaining(['0', 'A-WALL', 'A-DOOR', 'A-GLAZ', 'A-FURN', 'DIMENSIONS', 'TEXT']));
    expect(doc.currentLayer).toBe('A-WALL');

    expect(doc.dimStyle.name).toBe('ARCH-TICK');
    expect(doc.dimStyle.scale).toBe(50);
    expect(doc.dimStyle.textHeight).toBe(METRIC_DIM_STYLE_DEFAULTS.floorPlanPaper.textHeight);
    expect(doc.dimStyle.arrowSize).toBe(METRIC_DIM_STYLE_DEFAULTS.floorPlanPaper.arrowSize);
    expect(doc.dimStyle.textHeight * doc.dimStyle.scale).toBeCloseTo(160, 6);
    expect(doc.settings.annotativeScale).toBe(50);
    expect(getActiveAnnotationScale(doc)).toBe(50);
    expect(doc.dimStyle.precision).toBe(0);
    expect(doc.dimStyle.tickStyle).toBe('archtick');
    const archInList = doc.dimStyles?.find((s) => s.name === 'ARCH-TICK');
    expect(archInList?.scale).toBe(50);
    expect(archInList?.textHeight).toBe(3.2);

    expect(doc.layouts[0].paperSize).toBe('A3');
    expect(doc.layouts[0].orientation).toBe('landscape');
    expect(doc.layouts[0].scale).toBe(50);
    expect(doc.layouts[1].scale).toBe(50);
    // Camera is zoomed out to architectural scale so a 5×4 m room is visible from the first click
    expect(doc.camera.zoom).toBeLessThan(0.2);
  });

  it('draws a room with wall, door, dimension and text that passes A3 1:50 checks and measures accurately in PDF', () => {
    const doc = createEmptyFloorPlanSheetMm('Room_Check');
    const base = makeBaseProps(doc);

    // 900 mm architectural swing door block on A-DOOR
    doc.blocks['DOOR-900'] = {
      name: 'DOOR-900',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'd-leaf', layer: 'A-DOOR', type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 45, y: 0 }, { x: 45, y: 900 }, { x: 0, y: 900 }], closed: true },
        { ...base, id: 'd-arc', layer: 'A-DOOR', type: 'arc', center: { x: 0, y: 0 }, radius: 900, startAngle: 0, endAngle: Math.PI / 2 },
      ],
    };

    // 5000 × 4000 mm room drawn with the sheet's default wall width (150 mm), door, dimension & room label text
    const entities: CadEntity[] = [
      {
        ...base,
        id: 'room-wall',
        layer: doc.currentLayer,
        type: 'mline',
        points: [
          { x: 0, y: 0 },
          { x: 5000, y: 0 },
          { x: 5000, y: 4000 },
          { x: 0, y: 4000 },
        ],
        width: doc.settings.mlineWidth,
        justification: 'zero',
        closed: true,
        caps: false,
      },
      {
        ...base,
        id: 'room-door',
        layer: 'A-DOOR',
        type: 'insert',
        blockName: 'DOOR-900',
        position: { x: 2000, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
      },
      {
        ...base,
        id: 'room-dim-w',
        layer: 'DIMENSIONS',
        type: 'dimension',
        dimType: 'linear',
        p1: { x: 0, y: 4000 },
        p2: { x: 5000, y: 4000 },
        textPos: { x: 2500, y: 4700 },
        linearDir: 'horizontal',
      },
      {
        ...base,
        id: 'room-label',
        layer: 'TEXT',
        type: 'text',
        position: { x: 2500, y: 2000 },
        text: 'STUE',
        height: doc.settings.textHeight,
        rotation: 0,
        align: 'center',
      },
    ];
    doc.entities = entities;

    // 1. Pre-check: dimension text & ticks pass ISO 3098-1 / 129-1 legibility on A3 1:50 with zero warnings
    expect(checkDimLegibility(doc, doc.layouts[0])).toBeNull();

    // 2. Pre-check: fits cleanly on A3 1:50 with zero clipping warning
    expect(checkSheetFit(doc, doc.layouts[0])).toBeNull();

    // 3. Export real PDF and measure page size, geometry span, and printed font heights in mm
    const pdfBytes = exportDocumentToPdf(doc, doc.layouts[0]);
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    const mediaBox = /\/MediaBox\s*\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]/.exec(pdfText);
    expect(mediaBox).not.toBeNull();
    const pageW = Number(mediaBox![3]) - Number(mediaBox![1]);
    const pageH = Number(mediaBox![4]) - Number(mediaBox![2]);
    expect(pageW / PT_PER_MM).toBeCloseTo(420, 0);
    expect(pageH / PT_PER_MM).toBeCloseTo(297, 0);

    // Extract model clip region and measure printed strokes + text sizes
    const clip = /(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+) re W n/.exec(pdfText);
    expect(clip).not.toBeNull();
    const bodyStart = clip!.index + clip![0].length;
    const body = pdfText.slice(bodyStart, pdfText.indexOf('\nQ', bodyStart));

    // Room wall (5000 mm + 150 mm wall thickness centered = 5150 mm) at 1:50 = 103.0 mm
    const xs = [...body.matchAll(/(-?[\d.]+) (-?[\d.]+) [ml]\b/g)].map((m) => Number(m[1]));
    const printedSpanMm = (Math.max(...xs) - Math.min(...xs)) / PT_PER_MM;
    expect(printedSpanMm).toBeGreaterThan(100);
    expect(printedSpanMm).toBeLessThan(115);

    // Both dimension text (5000) and room text (STUE) must appear in the PDF at legible printed heights (≥ 2.5 mm)
    expect(body).toContain('(5000)');
    expect(body).toContain('(STUE)');
    const fontSizesMm = [...body.matchAll(/\/F\d+\s+([\d.]+)\s+Tf/g)].map((m) => Number(m[1]) / PT_PER_MM);
    expect(fontSizesMm.length).toBeGreaterThanOrEqual(2);
    // Dimension text: 3.2 mm printed; Room text: 3.6 mm printed (PDF writer may scale cap-height factor ~1.0–1.4)
    expect(Math.min(...fontSizesMm)).toBeGreaterThanOrEqual(2.5);
    expect(Math.max(...fontSizesMm)).toBeLessThanOrEqual(6.0);
  });

  it('has translated labels for all templates and section headings across all 13 languages', async () => {
    const keys = [
      'Blank Templates',
      'Sample Drawings',
      'New from Template',
      'Empty Floor Plan Sheet (mm, 1:50)',
      'Parts & Workshop (mm, 1:1)',
      'Open Template File (.dwt / .f2dt)…',
      'New drawing or choose template',
      '{template}: scale 1:{scale}, active layer {layer}.',
      ...DRAWING_TEMPLATES.map((t) => t.label),
      ...DRAWING_TEMPLATES.map((t) => t.description),
    ];
    for (const entry of APP_LANGUAGES) {
      await loadAppLanguage(entry.code);
      for (const key of keys) {
        const translated = trUi(key, entry.code);
        expect(translated.trim().length, `${entry.code}:${key}`).toBeGreaterThan(0);
        if (entry.code !== 'en') {
          expect(translated, `${entry.code}:${key} should not stay English`).not.toBe(key);
        }
      }
      const pickAnno = commandOptionLabel('Select Text to Make Annotative', 'CANNOSCALE', entry.code);
      const makeAnno = commandOptionLabel('Make 2 selected annotative', 'CANNOSCALE', entry.code);
      expect(pickAnno.trim().length, `${entry.code}:MAKEANNO-pick`).toBeGreaterThan(0);
      expect(makeAnno, `${entry.code}:MAKEANNO-count`).toContain('2');
      if (entry.code !== 'en') {
        expect(pickAnno, `${entry.code}:MAKEANNO-pick should not stay English`).not.toBe('Select Text to Make Annotative');
        expect(makeAnno, `${entry.code}:MAKEANNO-count should not stay English`).not.toBe('Make 2 selected annotative');
      }
    }
  });

  it('preserves saved startup choices from older versions and supports new template choices', () => {
    expect(normalizeStartupDrawing('blank')).toBe('blank');
    expect(normalizeStartupDrawing('sample')).toBe('sample');
    expect(normalizeStartupDrawing('floorplan-empty-mm')).toBe('floorplan-empty-mm');
    expect(normalizeStartupDrawing('blank-mm')).toBe('blank-mm');
    expect(normalizeStartupDrawing('blank-in')).toBe('blank-in');
    expect(normalizeStartupDrawing('flange')).toBe('flange');
    expect(normalizeStartupDrawing('floorplan')).toBe('sample');
    expect(normalizeStartupDrawing('unknown-legacy-value')).toBe('sample');
    expect(normalizeStartupDrawing(undefined)).toBe('sample');

    expect(isStartupBlankDrawing('blank')).toBe(true);
    expect(isStartupBlankDrawing('blank-mm')).toBe(true);
    expect(isStartupBlankDrawing('blank-in')).toBe(true);
    expect(isStartupBlankDrawing('floorplan-empty-mm')).toBe(true);
    expect(isStartupBlankDrawing('sample')).toBe(false);
    expect(isStartupSampleDrawing('sample')).toBe(true);
    expect(isStartupSampleDrawing('flange')).toBe(true);
    expect(isStartupSampleDrawing('floorplan-empty-mm')).toBe(false);

    // localStorage round-trip with older saved 'blank' and new 'floorplan-empty-mm'
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    try {
      store.set('desk2d_startup_v1', JSON.stringify({ drawing: 'blank', units: 'in', theme: 'light', configured: true }));
      const legacy = readStartupPreferences();
      expect(legacy.drawing).toBe('blank');
      expect(legacy.units).toBe('in');
      expect(legacy.theme).toBe('light');

      saveStartupPreferences({ ...legacy, drawing: 'floorplan-empty-mm', units: 'mm' });
      const updated = readStartupPreferences();
      expect(updated.drawing).toBe('floorplan-empty-mm');
      expect(updated.units).toBe('mm');

      saveStartupPreferences({ ...legacy, drawing: 'workshop-part-mm', units: 'mm' });
      const workshopPref = readStartupPreferences();
      expect(workshopPref.drawing).toBe('workshop-part-mm');
      expect(workshopPref.units).toBe('mm');
      expect(normalizeStartupDrawing('workshop-part-mm')).toBe('workshop-part-mm');
      expect(isStartupBlankDrawing('workshop-part-mm')).toBe(true);
      const startedWorkshop = createStartupDocument('workshop-part-mm', 'mm', 'Plate1');
      expect(startedWorkshop.example).toBe(false);
      expect(startedWorkshop.doc.entities).toHaveLength(0);
      expect(getActiveAnnotationScale(startedWorkshop.doc)).toBe(1);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
    }
  });

  it('creates an empty 1:1 mm Parts & Workshop template sharing METRIC_DIM_STYLE_DEFAULTS', () => {
    const doc = createWorkshopPartMm('Plate1');
    expect(doc.entities).toHaveLength(0);
    expect(doc.settings.units).toBe('mm');
    expect(doc.currentLayer).toBe('0');
    expect(doc.dimStyle.scale).toBe(1);
    expect(doc.dimStyle.textHeight).toBe(METRIC_DIM_STYLE_DEFAULTS.standard1to1.textHeight);
    expect(doc.dimStyle.arrowSize).toBe(METRIC_DIM_STYLE_DEFAULTS.standard1to1.arrowSize);
    expect(doc.dimStyle.extOffset).toBe(METRIC_DIM_STYLE_DEFAULTS.standard1to1.extOffset);
    expect(doc.dimStyle.extExtend).toBe(METRIC_DIM_STYLE_DEFAULTS.standard1to1.extExtend);
    expect(getActiveAnnotationScale(doc)).toBe(1);
    expect(doc.layouts[0].scale).toBe(1);
    expect(doc.layouts[1].scale).toBe(1);

    // 180 × 100 mm plate with linear dimensions fits cleanly on the 1:1 sheet with zero warnings
    const base = makeBaseProps(doc);
    doc.entities = [
      {
        ...base,
        id: 'plate',
        type: 'polyline',
        vertices: [{ x: 0, y: 0 }, { x: 180, y: 0 }, { x: 180, y: 100 }, { x: 0, y: 100 }],
        closed: true,
      },
      {
        ...base,
        id: 'dim-w',
        layer: 'DIMENSIONS',
        type: 'dimension',
        dimType: 'linear',
        p1: { x: 0, y: 100 },
        p2: { x: 180, y: 100 },
        textPos: { x: 90, y: 120 },
        linearDir: 'horizontal',
      },
    ];
    expect(checkDimLegibility(doc, doc.layouts[0])).toBeNull();
    expect(checkSheetFit(doc, doc.layouts[0])).toBeNull();
  });

  it('keeps displayed scale, dimension scale, and text height synchronized across templates, scale changes, and saved files', async () => {
    // 1. Floor plan sample and empty floor plan sheet both report 1:50 with 160 mm model dim text
    const sample = createFloorPlanSample();
    expect(getActiveAnnotationScale(sample)).toBe(50);
    expect(sample.dimStyle.scale).toBe(50);
    expect(sample.dimStyle.textHeight * sample.dimStyle.scale).toBeCloseTo(160, 6);
    expect(getActiveAnnotationScale(createMechanicalFlangeSample())).toBe(1);

    // 2. Switching scale via applyAnnotationScale updates annotativeScale, dimStyle.scale, and textHeight together
    const floor = createEmptyFloorPlanSheetMm('Plan');
    const to1 = applyAnnotationScale(floor, 1);
    expect(getActiveAnnotationScale(to1)).toBe(1);
    expect(to1.settings.annotativeScale).toBe(1);
    expect(to1.dimStyle.scale).toBe(1);
    expect(to1.dimStyles?.find((s) => s.name === to1.dimStyle.name)?.scale).toBe(1);
    expect(to1.settings.textHeight).toBeCloseTo(3.6, 4);

    const back50 = applyAnnotationScale(to1, 50);
    expect(getActiveAnnotationScale(back50)).toBe(50);
    expect(back50.dimStyle.scale).toBe(50);
    expect(back50.settings.textHeight).toBeCloseTo(180, 4);

    // 3. CANNOSCALE command starts at 1:50 on the 1:50 template and keeps dimStyle.scale & textHeight in sync
    const st = startCommand('CANNOSCALE', floor, new Set()).nextState!;
    expect(st.prompt).toContain('1:50');
    const res = handleCommandInput(st, '1:10', floor, null, 1);
    const scaled = res.docPatch!(floor);
    expect(getActiveAnnotationScale(scaled)).toBe(10);
    expect(scaled.settings.annotativeScale).toBe(10);
    expect(scaled.dimStyle.scale).toBe(10);
    expect(scaled.settings.textHeight).toBeCloseTo(36, 4);

    // 4. Changing dimStyle.scale via setCurrentDimStyle keeps status scale in sync
    const viaDimStyle = setCurrentDimStyle(floor, { ...floor.dimStyle, scale: 20 });
    expect(getActiveAnnotationScale(viaDimStyle)).toBe(20);
    expect(viaDimStyle.settings.annotativeScale).toBe(20);

    // 5. Reopening saved .f2d (both current and legacy without annotativeScale), .dxf, and .dwg preserves 1:50
    const reopenedF2d = deserializeProject(serializeProject(floor));
    expect(getActiveAnnotationScale(reopenedF2d)).toBe(50);
    expect(reopenedF2d.dimStyle.scale).toBe(50);

    const legacyJson = JSON.parse(serializeProject(floor));
    delete legacyJson.document.settings.annotativeScale;
    const reopenedLegacy = deserializeProject(JSON.stringify(legacyJson));
    expect(getActiveAnnotationScale(reopenedLegacy)).toBe(50);
    const annoText: CadEntity = {
      ...makeBaseProps(reopenedLegacy),
      id: 't-anno',
      type: 'text',
      position: { x: 0, y: 0 },
      text: 'NOTE',
      height: 3.6,
      rotation: 0,
      align: 'left',
      annotative: true,
    };
    expect(getAnnotativeScaleFactor(reopenedLegacy, annoText)).toBe(50);

    const reopenedDxf = parseDxf(writeDxf(floor), 'Plan.dxf');
    expect(getActiveAnnotationScale(reopenedDxf)).toBe(50);
    expect(reopenedDxf.dimStyle.scale).toBe(50);

    const reopenedDwg = (await parseDwg(writeDwgR2000(floor), 'Plan.dwg')).doc;
    expect(getActiveAnnotationScale(reopenedDwg)).toBe(50);
    expect(reopenedDwg.dimStyle.scale).toBe(50);

    // 6. Post-selection notice states both scale and active layer in English and Danish
    await loadAppLanguage('da');
    expect(formatTemplateSetupNotice('Empty Floor Plan Sheet (mm, 1:50)', floor, 'en')).toBe(
      'Empty Floor Plan Sheet (mm, 1:50): scale 1:50, active layer A-WALL.',
    );
    expect(formatTemplateSetupNotice('Empty Floor Plan Sheet (mm, 1:50)', floor, 'da')).toBe(
      'Tomt plantegningsark (mm, 1:50): målestok 1:50, aktivt lag A-WALL.',
    );
  });

  it('converts model text height to paper height when making 1:50 text annotative so visual size stays identical until scale changes (R2-F1)', () => {
    const floor = createEmptyFloorPlanSheetMm('Plan');
    const base = makeBaseProps(floor);
    floor.entities = [
      {
        ...base,
        id: 'room-txt',
        type: 'text',
        position: { x: 2000, y: 1500 },
        text: 'STUE',
        height: floor.settings.textHeight, // 180 mm in model (= 3.6 mm on 1:50 paper)
        rotation: 0,
        align: 'center',
      },
      {
        ...base,
        id: 'room-mtxt',
        type: 'mtext',
        position: { x: 2000, y: 1000 },
        text: 'NOTE',
        height: 180,
        width: 1000,
        rotation: 0,
        lineSpacing: 1.35,
      },
    ];
    const st = startCommand('CANNOSCALE', floor, new Set(['room-txt', 'room-mtxt'])).nextState!;
    const res = handleCommandInput(st, 'MAKEANNO', floor, null, 1);
    const marked = res.docPatch!(floor);
    const txt = marked.entities.find((e) => e.id === 'room-txt');
    const mtxt = marked.entities.find((e) => e.id === 'room-mtxt');
    expect(txt?.type === 'text' && txt.annotative).toBe(true);
    expect(txt?.type === 'text' && txt.height).toBeCloseTo(3.6, 4);
    expect(mtxt?.type === 'mtext' && mtxt.annotative).toBe(true);
    expect(mtxt?.type === 'mtext' && mtxt.height).toBeCloseTo(3.6, 4);
    expect(mtxt?.type === 'mtext' && mtxt.width).toBeCloseTo(20, 4);

    // Effective visual height at 1:50 stays 180 mm (not 9000 mm!), and at 1:100 scales cleanly to 360 mm
    expect(txt?.type === 'text' ? txt.height * getAnnotativeScaleFactor(marked, txt) : 0).toBeCloseTo(180, 4);
    const at100 = applyAnnotationScale(marked, 100);
    const txt100 = at100.entities.find((e) => e.id === 'room-txt')!;
    expect(txt100.type === 'text' ? txt100.height * getAnnotativeScaleFactor(at100, txt100) : 0).toBeCloseTo(360, 4);

    // Running MAKEANNO again on already-annotative text must NOT divide a second time
    const st2 = startCommand('CANNOSCALE', marked, new Set(['room-txt'])).nextState!;
    const markedAgain = handleCommandInput(st2, 'MAKEANNO', marked, null, 1).docPatch!(marked);
    const txtAgain = markedAgain.entities.find((e) => e.id === 'room-txt');
    expect(txtAgain?.type === 'text' && txtAgain.height).toBeCloseTo(3.6, 4);
  });

  it('verifies unit, active scale, active layer and PDF dimension height for every template', () => {
    const cases: Array<{
      id: (typeof DRAWING_TEMPLATES)[number]['id'];
      units: 'mm' | 'in';
      scale: number;
      layer: string;
      expectedPaperDimMm: number;
      dimSpan: number;
      dimOffset: number;
    }> = [
      { id: 'blank-mm', units: 'mm', scale: 1, layer: '0', expectedPaperDimMm: 2.5, dimSpan: 100, dimOffset: 20 },
      { id: 'blank-in', units: 'in', scale: 1, layer: '0', expectedPaperDimMm: 0.125 * 25.4, dimSpan: 4, dimOffset: 0.8 },
      { id: 'floorplan-empty-mm', units: 'mm', scale: 50, layer: 'A-WALL', expectedPaperDimMm: 3.2, dimSpan: 5000, dimOffset: 700 },
      { id: 'workshop-part-mm', units: 'mm', scale: 1, layer: '0', expectedPaperDimMm: 2.5, dimSpan: 180, dimOffset: 20 },
      { id: 'floorplan', units: 'mm', scale: 50, layer: 'A-WALL', expectedPaperDimMm: 3.2, dimSpan: 5000, dimOffset: 700 },
      { id: 'flange', units: 'mm', scale: 1, layer: '0', expectedPaperDimMm: 6, dimSpan: 100, dimOffset: 20 },
    ];

    for (const c of cases) {
      const doc = createTemplateDocument(c.id, 'CheckTpl');
      expect(doc.settings.units, c.id).toBe(c.units);
      expect(getActiveAnnotationScale(doc), c.id).toBe(c.scale);
      expect(doc.currentLayer, c.id).toBe(c.layer);
      const unitToMm = c.units === 'in' ? 25.4 : 1;
      const modelDimHeight = doc.dimStyle.textHeight * (doc.dimStyle.scale ?? 1);
      const layoutScale = doc.layouts[0].scale || 1;
      const paperDimHeightMm = (modelDimHeight * unitToMm) / layoutScale;
      if (c.id === 'flange') {
        expect(paperDimHeightMm, c.id).toBeGreaterThanOrEqual(2.5);
      } else {
        expect(paperDimHeightMm, c.id).toBeCloseTo(c.expectedPaperDimMm, 2);
      }

      // Export a real PDF with a linear dimension and verify the dimension text appears at legible printed cap-height
      const base = makeBaseProps(doc);
      const probe = {
        ...doc,
        entities: [
          ...doc.entities,
          {
            ...base,
            id: `probe-line-${c.id}`,
            type: 'line' as const,
            p1: { x: 0, y: 0 },
            p2: { x: c.dimSpan, y: 0 },
          },
          {
            ...base,
            id: `probe-dim-${c.id}`,
            layer: 'DIMENSIONS',
            type: 'dimension' as const,
            dimType: 'linear' as const,
            p1: { x: 0, y: 0 },
            p2: { x: c.dimSpan, y: 0 },
            textPos: { x: c.dimSpan / 2, y: c.dimOffset },
            linearDir: 'horizontal' as const,
          },
        ],
      };
      const pdfBytes = exportDocumentToPdf(probe, { ...probe.layouts[0], scale: c.scale });
      const pdfText = new TextDecoder('latin1').decode(pdfBytes);
      const fontSizesMm = [...pdfText.matchAll(/\/F\d+\s+([\d.]+)\s+Tf/g)].map((m) => Number(m[1]) / PT_PER_MM);
      expect(fontSizesMm.length, c.id).toBeGreaterThan(0);
      // PDF cap-height scaling (Helvetica cap ratio ~0.718 -> Tf = capHeight / 0.718)
      const capHeightsMm = fontSizesMm.map((f) => f * 0.718);
      expect(
        capHeightsMm.some((h) => Math.abs(h - c.expectedPaperDimMm) < 0.35),
        `${c.id}: expected ~${c.expectedPaperDimMm} mm cap height in PDF, got ${capHeightsMm.map((h) => h.toFixed(2)).join(', ')}`,
      ).toBe(true);
    }
  });
});
