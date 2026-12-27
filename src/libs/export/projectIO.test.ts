import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createDefaultLayers,
  CUSTOM_PROPERTY_MAX_COUNT,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import {
  collectChunksToBlob,
  collectChunksToBlobNow,
  deserializeAutosaveProject,
  deserializeProject,
  isLargeProject,
  serializeAutosaveChunks,
  serializeProject,
  serializeProjectBlob,
  serializeProjectChunks,
} from './projectIO';

const BASE = {
  layer: '0',
  color: 'BYLAYER',
  linetype: 'BYLAYER',
  lineweight: -1,
  ltscale: 1,
  visible: true,
};

/** Builds a rich v4 document exercising every supported entity type and top-level document table. */
function buildFullFeatureDocument(): CadDocument {
  const doc = createBlankDocument('FullRoundTrip', 'mm');
  doc.layers = [
    ...createDefaultLayers(),
    {
      name: 'WALLS',
      color: '#ff3366',
      linetype: 'DASHED',
      linetypeName: 'DASHED2',
      lineweight: 0.35,
      visible: true,
      frozen: true,
      locked: true,
      printable: false,
      transparency: 0.25,
      handle: '1A',
      description: 'Exterior walls',
      plotStyleName: 'Thick',
    },
  ];
  doc.currentLayer = 'WALLS';
  doc.activeSpace = 'model';
  doc.camera = { x: 125.5, y: -42.25, zoom: 2.5 };
  doc.ucs = { origin: { x: 100, y: 200 }, rotation: Math.PI / 6 };
  doc.namedViews = [{ id: 'nv1', name: 'Detail A', camera: { x: 10, y: 20, zoom: 4 } }];
  doc.groups = { g1: { name: 'Bolts' } } as CadDocument['groups'];
  doc.customAliases = { MYL: 'LINE' };
  doc.tiledVports = '2v';
  doc.dimStyle = {
    ...doc.dimStyle,
    textHeight: 3.5,
    precision: 3,
    unitSuffix: ' mm',
    arrowSize: 2.5,
    extOffset: 1,
    extExtend: 2,
    lineIncrement: 5,
    scale: 1,
    textColor: '#00ff00',
    lineColor: 'BYLAYER',
    tickStyle: 'archtick',
    altUnits: true,
    altScale: 0.03937,
    altSuffix: ' in',
    toleranceMode: 'deviation',
    toleranceUpper: 0.1,
    toleranceLower: -0.05,
    linearFactor: 1,
    roundOff: 0.5,
    unitFormat: 2,
    zeroSuppression: 8,
  };
  doc.dimStyles = [{ ...doc.dimStyle, name: 'ISO-25' }];
  doc.textStyles = [
    { name: 'Standard', fontFamily: 'sans', height: 2.5, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false },
    { name: 'Title', fontFamily: 'mono', height: 5, widthFactor: 0.9, obliqueDeg: 10, bold: true, italic: true },
  ];
  doc.currentTextStyle = 'Title';
  doc.settings = {
    ...doc.settings,
    units: 'cm',
    precision: 4,
    isoplane: 'right',
    gridSpacing: 25,
    gridMajorEvery: 5,
    snapSpacing: 5,
    polarAngleDeg: 30,
    ltscale: 2,
    linetypeUnits: 'drawing',
    psltscale: true,
    linetypeModelScale: 1.5,
    linetypePatterns: { CUSTOM_DASH: [10, -5, 2, -5] },
    pdmode: 34,
    pdsize: 4,
    filletRadius: 5,
    chamferDist1: 3,
    chamferDist2: 4,
    offsetDist: 10,
    donutInner: 2,
    donutOuter: 6,
    hatchPattern: 'ANSI31',
    dimLayer: 'WALLS',
    hatchScale: 2,
    hatchAngle: 45,
    textHeight: 3,
    polygonSides: 6,
    slotWidth: 12,
    mlineWidth: 150,
    mlineJustification: 'zero',
    annotativeScale: 1,
    defaultTransparency: 0.1,
    osmode: 39,
    autosnap: 55,
    dynmode: 3,
    cmdecho: 1,
  };

  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  doc.blocks = {
    VALVE: {
      name: 'VALVE',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...BASE, id: 'be1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } } as CadEntity,
      ],
      attDefs: [
        {
          tag: 'TAG',
          prompt: 'Valve tag',
          defaultValue: 'V1',
          position: { x: 5, y: 5 },
          height: 3,
          rotation: 0,
          align: 'center',
          invisible: false,
          constant: false,
          otherFlags: 0,
          layer: '0',
          styleName: 'Standard',
          widthFactor: 1,
          obliqueDeg: 0,
          color: '#ffffff',
        },
      ],
      dynamicParams: [
        { id: 'dp1', kind: 'visibility', name: 'State', position: { x: 0, y: 0 }, states: { Open: [0], Closed: [] } } as never,
      ],
      connectionPins: [{ id: 'P1', name: 'In', position: { x: 0, y: 0 }, direction: 'left' }],
      autoWipeout: true,
      visibilityStates: ['Open', 'Closed'],
    } as CadDocument['blocks'][string],
  };

  doc.entities = [
    {
      ...BASE,
      id: 'e_line',
      type: 'line',
      p1: { x: 0, y: 0 },
      p2: { x: 100.123456789, y: 50.987654321 },
      filletMemory: { kind: 'fillet', corner: { x: 0, y: 0 }, line1Id: 'a', line2Id: 'b', line1End: 0, line2End: 1, value1: 5 },
      slotMeta: { kind: 'straight', width: 10, center1: { x: 0, y: 0 }, center2: { x: 20, y: 0 } },
    },
    {
      ...BASE,
      id: 'e_pline',
      type: 'polyline',
      closed: true,
      width: 0.5,
      vertices: [
        { x: 0, y: 0, bulge: 0.414213562 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ],
    },
    { ...BASE, id: 'e_circle', type: 'circle', center: { x: 20, y: 30 }, radius: 15 },
    { ...BASE, id: 'e_arc', type: 'arc', center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI, clockwise: false },
    { ...BASE, id: 'e_ellipse', type: 'ellipse', center: { x: 5, y: 5 }, rx: 10, ry: 5, rotation: 0.2, startAngle: 0, endAngle: Math.PI },
    {
      ...BASE,
      id: 'e_spline',
      type: 'spline',
      closed: false,
      degree: 3,
      points: [{ x: 0, y: 0 }, { x: 5, y: 10 }, { x: 15, y: -5 }, { x: 20, y: 0 }],
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      weights: [1, 1, 1, 1],
    },
    { ...BASE, id: 'e_xline', type: 'xline', origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 } },
    { ...BASE, id: 'e_ray', type: 'ray', origin: { x: 1, y: 1 }, dir: { x: 0, y: 1 } },
    { ...BASE, id: 'e_point', type: 'point', position: { x: 7, y: 8 }, angle: 0.5 },
    { ...BASE, id: 'e_text', type: 'text', position: { x: 1, y: 2 }, text: 'Hello', height: 5, rotation: 0, align: 'center', bold: true, italic: false, styleName: 'Title', widthFactor: 1, obliqueDeg: 0, fieldExpr: '%<\\AcVar Date>%' },
    { ...BASE, id: 'e_mtext', type: 'mtext', position: { x: 3, y: 4 }, text: 'Line1\\PLine2', height: 4, width: 50, rotation: 0, lineSpacing: 1.2, bold: false, italic: true, backgroundMask: true, styleName: 'Standard', maskColor: '#112233', fieldExpr: '' },
    {
      ...BASE,
      id: 'e_hatch',
      type: 'hatch',
      loops: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]],
      associativeBoundary: { loops: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]], pieces: [{ outer: 0, holes: [] }] },
      pattern: 'ANSI31',
      scale: 1,
      angle: 0,
      solidOpacity: 0.5,
    },
    {
      ...BASE,
      id: 'e_grad',
      type: 'gradient',
      loops: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }]],
      color1: '#ff0000',
      color2: '#0000ff',
      gradientStyle: 'linear',
      angle: 45,
      opacity: 0.8,
    },
    { ...BASE, id: 'e_region', type: 'region', loops: [[{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }]], fillOpacity: 0.3 },
    {
      ...BASE,
      id: 'e_dim',
      type: 'dimension',
      dimType: 'aligned',
      p1: { x: 0, y: 0 },
      p2: { x: 30, y: 40 },
      textPos: { x: 15, y: 25 },
      p3: { x: 0, y: 40 },
      jogPoint: { x: 5, y: 5 },
      ordinateOrigin: { x: 0, y: 0 },
      ordinateRotation: 0,
      rotation: 0,
      dimScale: 1,
      styleName: 'ISO-25',
      textOverride: '50',
      breaks: [{ x: 1, y: 1 }],
    },
    {
      ...BASE,
      id: 'e_tol',
      type: 'tolerance',
      position: { x: 50, y: 50 },
      height: 5,
      symbol: 'position',
      diameterSymbol: true,
      toleranceValue: '0.05',
      materialCondition: 'M',
      datum1: 'A',
      datum2: 'B',
      datum3: 'C',
      rotation: 0,
      extraRows: ['row2'],
      rawRows: [['a', 'b']],
    },
    { ...BASE, id: 'e_arctext', type: 'arctext', center: { x: 0, y: 0 }, radius: 20, startAngle: 0, endAngle: 1, text: 'CURVE', height: 3, side: 'convex', offsetFromArc: 1 },
    { ...BASE, id: 'e_leader', type: 'leader', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], text: 'Note', textHeight: 3, arrowSize: 2, blockName: 'VALVE', extraLeaders: [[{ x: 2, y: 2 }, { x: 10, y: 10 }]] },
    {
      ...BASE,
      id: 'e_insert',
      type: 'insert',
      blockName: 'VALVE',
      position: { x: 10, y: 10 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributes: { TAG: 'V-101' },
      attributeTags: { TAG: 'TAG' },
      exactAttributes: true,
      attributeOverrides: {
        TAG: { position: { x: 15, y: 15 }, height: 3, rotation: 0, align: 'left', invisible: false, widthFactor: 1, obliqueDeg: 0, layer: '0', styleName: 'Standard', color: '#00ff00' },
      },
      dynamicValues: { stretchX: 5, stretchY: 0, flipX: false, flipY: true, extraRotation: 0, visibilityState: 'Open' },
    },
    { ...BASE, id: 'e_donut', type: 'donut', center: { x: 30, y: 30 }, innerRadius: 2, outerRadius: 6 },
    { ...BASE, id: 'e_wipeout', type: 'wipeout', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], showFrame: true },
    {
      ...BASE,
      id: 'e_table',
      type: 'table',
      position: { x: 0, y: 0 },
      rows: 2,
      cols: 2,
      textHeight: 3,
      title: 'BOM',
      colWidths: [20, 20],
      rowHeights: [8, 8],
      cells: [['A', 'B'], ['1', '2']],
      dataLinkMeta: { sourceName: 'bom.csv', sessionSourceId: 's1', format: 'csv', sheetName: 'Sheet1', lastSyncedAt: '2026-12-25T00:00:00Z', rowCount: 2, colCount: 2 },
    },
    {
      ...BASE,
      id: 'e_mline',
      type: 'mline',
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      width: 150,
      closed: false,
      caps: true,
      openings: [{ id: 'op1', insertId: 'e_insert', segmentIndex: 0, offsetAlong: 50, width: 90 }],
    },
    {
      ...BASE,
      id: 'e_image',
      type: 'image',
      position: { x: 0, y: 0 },
      width: 100,
      height: 50,
      rotation: 0,
      opacity: 0.9,
      underlay: true,
      dataUrl: tinyPng,
      file: 'photo.png',
      pixels: { w: 100, h: 50 },
      clipPolygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 10 }],
    },
    {
      ...BASE,
      id: 'e_xref',
      type: 'xref',
      name: 'BASE',
      fileName: 'base.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      layerOverrides: { WALLS: { color: '#0000ff', lineweight: 0.25, visible: true } },
      layers: createDefaultLayers(),
      entities: [{ ...BASE, id: 'xr1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 5, y: 5 } }],
    },
    {
      ...BASE,
      id: 'e_pdf',
      type: 'pdfunderlay',
      name: 'FLANGE',
      fileName: 'flange.pdf',
      position: { x: 0, y: 0 },
      scale: 1,
      rotation: 0,
      mirrored: false,
      opacity: 0.75,
      width: 210,
      height: 297,
      pageNumber: 1,
      pageCount: 1,
      pages: [[{ ...BASE, id: 'p1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }]],
      pageDimensions: [{ width: 210, height: 297 }],
      showFrame: true,
      snapEnabled: true,
      previewDataUrl: tinyPng,
    },
  ] as unknown as CadEntity[];

  doc.layouts = [
    {
      id: 'layout_1',
      name: 'Sheet 1',
      paperSize: 'A3',
      orientation: 'landscape',
      scale: 1,
      monochrome: true,
      showTitleBlock: true,
      title: 'Plan',
      author: 'Desk2D',
      drawingNumber: 'D-01',
      revision: 'A',
      includeLayers: true,
      pdfA: false,
      tiledPrint: false,
      tileOverlapMm: 10,
      tileCropMarks: true,
      tileScale: 1,
      paperEntities: [{ ...BASE, id: 'pe1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } } as CadEntity],
      viewports: [
        {
          id: 'vp1',
          x: 10,
          y: 10,
          width: 200,
          height: 150,
          scale: 0.5,
          locked: false,
          camera: { x: 0, y: 0, zoom: 1 },
          frozenLayers: ['WALLS'],
          clipPolygon: [{ x: 10, y: 10 }, { x: 210, y: 10 }, { x: 210, y: 160 }],
          layerOverrides: { '0': { color: '#111111', lineweight: 0.18, visible: true } },
        },
      ],
    },
  ] as CadDocument['layouts'];

  doc.traces = [
    {
      id: 'tr1',
      name: 'Review 1',
      author: 'QA',
      visible: true,
      entities: [{ ...BASE, id: 'te1', type: 'circle', center: { x: 1, y: 1 }, radius: 2 } as CadEntity],
    },
  ] as CadDocument['traces'];
  doc.activeTraceId = 'tr1';
  doc.layerStates = [{ id: 'ls1', name: 'Print', layers: createDefaultLayers(), createdAt: '2026-12-25T00:00:00Z' }];
  doc.constraints = [
    { id: 'c1', category: 'dimensional', kind: 'distance', entityIds: ['e_line'], expression: 'W', parameterName: 'W', targetValue: 100 },
  ] as CadDocument['constraints'];
  doc.parameters = [{ name: 'W', value: 100, expression: '50*2', description: 'Width' }];
  doc.ctbTable = [{ sourceColor: '#ff0000', outputColor: '#000000', lineweightMm: 0.25, screening: 100 }];
  doc.stbTable = [{ name: 'Normal', outputColor: 'OBJECT', lineweightMm: 0.18, screening: 80, description: 'Default' }];
  doc.plotStyleMode = 'stb';
  doc.activePlotStyleTableName = 'Normal.stb';
  (doc as CadDocument & { dataLinks?: unknown }).dataLinks = {
    dl1: { id: 'dl1', name: 'BOM', sourceName: 'bom.csv', sheetName: 'Sheet1', headers: ['Part', 'Qty'], rows: [['A', '2']] },
  };
  doc.sectionStyles = [
    { id: 'ss1', name: 'Steel', strokeColor: '#000000', lineweight: 0.5, fillColor: '#cccccc', fillOpacity: 0.4 },
  ] as CadDocument['sectionStyles'];
  doc.customHatchPatterns = [
    { name: 'MYPAT', lines: [{ angleDeg: 45, originX: 0, originY: 0, deltaX: 0, deltaY: 5, dashes: [2, -1] }] },
  ] as CadDocument['customHatchPatterns'];
  doc.wireNets = [
    { id: 'wn1', wireNumber: 'W001', entityId: 'e_pline', from: { insertId: 'e_insert', pinId: 'P1' }, to: { insertId: 'e_insert', pinId: 'P1' } },
  ] as CadDocument['wireNets'];
  doc.paletteFolders = [
    { id: 'pf1', name: 'My Valves', blocks: { VALVE: doc.blocks.VALVE } },
  ] as CadDocument['paletteFolders'];
  doc.customProperties = { Project: 'Bridge-42', Client: 'Public' };

  return doc;
}

describe('P1 · Save and reopen (.f2d) preserves every entity, table, layer, style and property without mutating source', () => {
  it('round-trips a full-feature v4 drawing through serializeProject, serializeProjectChunks and serializeProjectBlob identically', async () => {
    const doc = buildFullFeatureDocument();
    const beforeJson = JSON.stringify(doc);

    const pretty = serializeProject(doc, false);
    const chunked = Array.from(serializeProjectChunks(doc)).join('');
    const blobText = await (await serializeProjectBlob(doc)).text();
    expect(isLargeProject(doc)).toBe(false);
    expect(blobText).toMatch(/^\{\n/);

    // Source document is never mutated during serialization.
    expect(JSON.stringify(doc)).toBe(beforeJson);

    for (const raw of [pretty, chunked, blobText]) {
      const reopened = deserializeProject(raw, 'Fallback');
      expect(reopened.name).toBe('FullRoundTrip');
      expect(reopened.entities).toHaveLength(doc.entities.length);
      expect(reopened.entities.map((e) => e.type)).toEqual(doc.entities.map((e) => e.type));
      const line = reopened.entities[0] as Extract<CadEntity, { type: 'line' }>;
      expect(line.p2.x).toBeCloseTo(100.123456789, 9);
      expect(line.p2.y).toBeCloseTo(50.987654321, 9);
      expect(reopened.layers.find((l) => l.name === 'WALLS')).toMatchObject({
        color: '#ff3366',
        frozen: true,
        locked: true,
        printable: false,
        transparency: 0.25,
      });
      expect(reopened.currentLayer).toBe('WALLS');
      expect(reopened.camera).toEqual(doc.camera);
      expect(reopened.ucs).toEqual(doc.ucs);
      expect(reopened.namedViews).toEqual(doc.namedViews);
      expect(reopened.dimStyle.tickStyle).toBe('archtick');
      expect(reopened.dimStyles).toHaveLength(1);
      expect(reopened.textStyles).toHaveLength(2);
      expect(reopened.settings.units).toBe('cm');
      expect(reopened.settings.linetypePatterns).toEqual({ CUSTOM_DASH: [10, -5, 2, -5] });
      expect(reopened.blocks.VALVE.connectionPins).toHaveLength(1);
      expect(reopened.layouts[0].viewports?.[0].layerOverrides?.['0']?.color).toBe('#111111');
      expect(reopened.traces).toHaveLength(1);
      expect(reopened.activeTraceId).toBe('tr1');
      expect(reopened.layerStates).toHaveLength(1);
      expect(reopened.constraints).toHaveLength(1);
      expect(reopened.parameters).toEqual(doc.parameters);
      expect(reopened.ctbTable).toEqual(doc.ctbTable);
      expect(reopened.stbTable).toEqual(doc.stbTable);
      expect(reopened.plotStyleMode).toBe('stb');
      expect(reopened.activePlotStyleTableName).toBe('Normal.stb');
      expect((reopened as CadDocument & { dataLinks?: Record<string, { rows: string[][] }> }).dataLinks?.dl1.rows).toEqual([['A', '2']]);
      expect(reopened.tiledVports).toBe('2v');
      expect(reopened.sectionStyles).toHaveLength(1);
      expect(reopened.customHatchPatterns).toHaveLength(1);
      expect(reopened.wireNets).toHaveLength(1);
      expect(reopened.paletteFolders).toHaveLength(1);
      expect(reopened.customProperties).toEqual({ Project: 'Bridge-42', Client: 'Public' });
    }
  });

  it('serializeProjectChunks handles blocks with extra metadata and empty objects; serializeAutosaveChunks handles multi-tab bundles', async () => {
    const docA = buildFullFeatureDocument();
    const docB = createBlankDocument('TabB', 'in');
    const chunks = Array.from(serializeAutosaveChunks([docA, docB], (d) => (d === docA ? 'Plan.dxf' : undefined)));
    const parsed = JSON.parse(chunks.join('')) as { format: string; schemaVersion: number; docs: string[] };
    expect(parsed.format).toBe('Free2dCadAutosaveMultiTab');
    expect(parsed.docs).toHaveLength(2);
    expect(deserializeAutosaveProject(parsed.docs[0]).sourceFileName).toBe('Plan.dxf');
    expect(deserializeAutosaveProject(parsed.docs[1]).sourceFileName).toBeUndefined();

    // collectChunksToBlobNow & collectChunksToBlob produce identical text.
    const blobNow = collectChunksToBlobNow(chunks);
    const blobAsync = await collectChunksToBlob(chunks);
    expect(await blobNow.text()).toBe(await blobAsync!.text());
  });
});

describe('P8 · Older file formats, bare documents and future schemaVersion rejection', () => {
  it.each([1, 2, 3, 4])('opens valid older schemaVersion %i files and fills missing optional tables with safe defaults', (ver) => {
    const minimal = JSON.stringify({
      format: 'Free2dCad',
      schemaVersion: ver,
      document: {
        name: `LegacyV${ver}`,
        entities: [{ ...BASE, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
      },
    });
    const doc = deserializeProject(minimal, 'Fallback');
    expect(doc.name).toBe(`LegacyV${ver}`);
    expect(doc.entities).toHaveLength(1);
    expect(doc.layers.length).toBeGreaterThan(0);
    expect(doc.layouts.length).toBeGreaterThan(0);
    expect(doc.activeSpace).toBe('model');
    expect(doc.plotStyleMode).toBe('ctb');
    expect(doc.tiledVports).toBe('single');
    expect(doc.settings.osnapModes).toBeDefined();
  });

  it('opens a bare legacy document without wrapper and recovers gracefully from invalid camera/UCS or blank name', () => {
    const bare = JSON.stringify({
      name: '   ',
      entities: [{ ...BASE, id: 'c1', type: 'circle', center: { x: 5, y: 5 }, radius: 3 }],
      camera: { x: 0, y: 0, zoom: -5 }, // invalid zoom -> falls back to default camera
      ucs: { origin: { x: 'bad', y: 0 }, rotation: 0 }, // invalid UCS -> falls back to default UCS
    });
    const doc = deserializeProject(bare, 'RecoveredName');
    expect(doc.name).toBe('RecoveredName');
    expect(doc.entities).toHaveLength(1);
    expect(doc.camera.zoom).toBeGreaterThan(0);
    expect(doc.ucs).toEqual(createBlankDocument('x').ucs);
  });

  it.each([0, -1, 5, 99, 1.5, '4', null])('rejects unsupported or future schemaVersion %s explicitly', (badVer) => {
    const raw = JSON.stringify({
      format: 'Free2dCad',
      schemaVersion: badVer,
      document: { entities: [] },
    });
    expect(() => deserializeProject(raw)).toThrow(/schemaVersion/i);
  });
});

describe('P7 · Corrupted files, invalid fields, prototype pollution and recursion depth guards', () => {
  const wrap = (docPatch: Record<string, unknown>) =>
    JSON.stringify({
      format: 'Free2dCad',
      schemaVersion: 4,
      document: { name: 'Test', entities: [], ...docPatch },
    });

  it('rejects malformed/truncated JSON and non-object roots', () => {
    expect(() => deserializeProject('')).toThrow();
    expect(() => deserializeProject('{"format":"Free2dCad","document":{"entities":[{')).toThrow();
    expect(() => deserializeProject('null')).toThrow(/Invalid Free2dCad/);
    expect(() => deserializeProject('[]')).toThrow(/Invalid Free2dCad/);
    expect(() => deserializeProject(JSON.stringify({ document: { entities: 'not-array' } }))).toThrow(/Invalid Free2dCad/);
  });

  it('rejects invalid entities across types (unknown type, NaN/missing coordinates, bad colors, bad data URLs, deep recursion)', () => {
    const badEntities: unknown[] = [
      null,
      { ...BASE, id: '', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } },
      { ...BASE, id: 'e', type: 'unknownType' },
      { ...BASE, id: 'e', type: 'line', color: 'javascript:alert(1)', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } },
      { ...BASE, id: 'e', type: 'line', transparency: 2, p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } },
      { ...BASE, id: 'e', type: 'line', clipPolygon: [{ x: 0, y: 0 }, { x: 1, y: 1 }], p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } },
      { ...BASE, id: 'e', type: 'line', filletMemory: { kind: 'bad' }, p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } },
      { ...BASE, id: 'e', type: 'line', slotMeta: { kind: 'straight', width: -1, center1: { x: 0, y: 0 }, center2: { x: 1, y: 0 } }, p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } },
      { ...BASE, id: 'e', type: 'circle', center: { x: 0, y: 0 }, radius: -5 },
      { ...BASE, id: 'e', type: 'ellipse', center: { x: 0, y: 0 }, rx: -1, ry: 2, rotation: 0 },
      { ...BASE, id: 'e', type: 'spline', closed: false, points: [{ x: 0, y: 0 }], degree: 0 },
      { ...BASE, id: 'e', type: 'text', position: { x: 0, y: 0 }, text: 'x', height: 2, rotation: 0, widthFactor: 0 },
      { ...BASE, id: 'e', type: 'mtext', position: { x: 0, y: 0 }, text: 'x', height: 2, width: -1, rotation: 0, lineSpacing: 1 },
      { ...BASE, id: 'e', type: 'hatch', loops: [], pattern: 'constructor', scale: 1, angle: 0 },
      { ...BASE, id: 'e', type: 'hatch', loops: [], associativeBoundary: { loops: [], pieces: [{ outer: 0, holes: [] }] }, pattern: 'SOLID', scale: 1, angle: 0 },
      { ...BASE, id: 'e', type: 'tolerance', position: { x: 0, y: 0 }, height: 2, symbol: '__proto__', toleranceValue: '0.1', materialCondition: 'M' },
      { ...BASE, id: 'e', type: 'arctext', center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: 1, text: 'a', height: 2, side: 'sideways' },
      { ...BASE, id: 'e', type: 'insert', blockName: 'toString', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
      { ...BASE, id: 'e', type: 'table', position: { x: 0, y: 0 }, rows: 5001, cols: 1, textHeight: 2, colWidths: [], rowHeights: [], cells: [] },
      { ...BASE, id: 'e', type: 'mline', points: [{ x: 0, y: 0 }], width: 10, closed: false, caps: false, openings: [{ id: '1', insertId: '2', segmentIndex: 0, offsetAlong: 1, width: 0 }] },
      { ...BASE, id: 'e', type: 'image', position: { x: 0, y: 0 }, width: 10, height: 10, rotation: 0, opacity: 1, dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
      { ...BASE, id: 'e', type: 'pdfunderlay', name: 'P', fileName: 'p.pdf', position: { x: 0, y: 0 }, scale: 1, rotation: 0, opacity: 1, width: 10, height: 10, pageNumber: 2, pageCount: 1, pages: [[]], showFrame: true, snapEnabled: true },
    ];
    for (const ent of badEntities) {
      expect(() => deserializeProject(wrap({ entities: [ent] })), JSON.stringify(ent)).toThrow(/Invalid Free2dCad/);
    }

    // Excessive xref nesting depth (> MAX_ENTITY_DEPTH = 16) is rejected.
    let nested: Record<string, unknown> = { ...BASE, id: 'leaf', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } };
    for (let d = 0; d < 18; d++) {
      nested = {
        ...BASE,
        id: `xr_${d}`,
        type: 'xref',
        name: `X${d}`,
        fileName: 'x.dxf',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        opacity: 1,
        loaded: true,
        entities: [nested],
      };
    }
    expect(() => deserializeProject(wrap({ entities: [nested] }))).toThrow(/Invalid Free2dCad/);
  });

  it('rejects every invalid top-level project table and blocks prototype-pollution keys', () => {
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
      ['layers', { layers: [{ name: '0', color: 'not-a-color!' }] }, /project layers/],
      ['layouts bad paper', { layouts: [{ id: 'l1', name: 'S', paperSize: 'HUGE' }] }, /project layouts/],
      ['layouts bad viewport', { layouts: [{ id: 'l1', name: 'S', viewports: [{ id: 'v', x: 0, y: 0, width: -1, height: 10, scale: 1, camera: { x: 0, y: 0, zoom: 1 }, frozenLayers: [] }] }] }, /project layouts/],
      ['viewport layerOverrides', { layouts: [{ id: 'l1', name: 'S', viewports: [{ id: 'v', x: 0, y: 0, width: 10, height: 10, scale: 1, camera: { x: 0, y: 0, zoom: 1 }, frozenLayers: [], layerOverrides: { constructor: { color: '#fff' } } }] }] }, /layerOverrides/],
      ['blocks forbidden key', { blocks: { constructor: { name: 'constructor', basePoint: { x: 0, y: 0 }, entities: [] } } }, /project blocks/],
      ['blocks bad dynamicParam', { blocks: { B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [], dynamicParams: [{ id: '1', kind: 'v', name: 'n', position: { x: 0, y: 0 }, states: { A: [-1] } }] } } }, /project blocks/],
      ['groups', { groups: { g1: { name: 123 } } }, /project groups/],
      ['traces', { traces: [{ id: 't', name: 'T', entities: 'bad' }] }, /project traces/],
      ['layerStates', { layerStates: [{ id: 'ls', name: 'S', layers: ['bad'] }] }, /layer states/],
      ['dimStyle', { dimStyle: { precision: 99 } }, /dimension style\./],
      ['dimStyles', { dimStyles: [{ name: 'ISO' }] }, /dimension styles/],
      ['settings units', { settings: { units: 'lightyear' } }, /project settings/],
      ['settings osnap forbidden', { settings: { osnapModes: { constructor: true } } }, /project settings/],
      ['settings linetypePatterns', { settings: { linetypePatterns: { bad: ['nope'] } } }, /project settings/],
      ['customAliases forbidden', { customAliases: { toString: 'LINE' } }, /custom aliases/],
      ['textStyles', { textStyles: [{ name: 'S', fontFamily: 'a', height: 'big' }] }, /text styles/],
      ['namedViews', { namedViews: [{ id: '1', name: 'V', camera: { x: 0, y: 0, zoom: 0 } }] }, /named views/],
      ['constraints', { constraints: [{ id: 'c', category: 'magic', kind: 'k', entityIds: [] }] }, /project constraints/],
      ['parameters', { parameters: [{ name: 'W', value: 'ten' }] }, /project parameters/],
      ['ctbTable', { ctbTable: [{ sourceColor: '#fff', outputColor: '#000', screening: 150 }] }, /plot styles/],
      ['stbTable', { stbTable: [{ name: '   ', outputColor: 'OBJECT' }] }, /stbTable/],
      ['plotStyleMode', { plotStyleMode: 'xyz' }, /plotStyleMode/],
      ['activePlotStyleTableName', { activePlotStyleTableName: 42 }, /activePlotStyleTableName/],
      ['dataLinks non-object', { dataLinks: [] }, /dataLinks/],
      ['dataLinks forbidden', { dataLinks: { constructor: { id: '1', name: 'n', sourceName: 's', headers: [], rows: [] } } }, /dataLinks entry/],
      ['dataLinks bad record', { dataLinks: { d1: { id: '1', name: 'n', sourceName: 's', headers: [1], rows: [] } } }, /dataLinks record/],
      ['tiledVports', { tiledVports: '9x9' }, /viewport layout/],
      ['sectionStyles', { sectionStyles: [{ id: '1', name: 'S', strokeColor: '#fff', lineweight: 1, fillOpacity: 2 }] }, /sectionStyles/],
      ['customHatchPatterns zero deltaY', { customHatchPatterns: [{ name: 'P', lines: [{ angleDeg: 0, originX: 0, originY: 0, deltaX: 0, deltaY: 0, dashes: [] }] }] }, /customHatchPatterns/],
      ['wireNets', { wireNets: [{ id: '1', wireNumber: 'W1', entityId: 'e1', from: { insertId: 'a' }, to: { insertId: 'b', pinId: 'p' } }] }, /wireNets/],
      ['paletteFolders non-array', { paletteFolders: {} }, /paletteFolders/],
      ['paletteFolders bad entry', { paletteFolders: [{ id: '1', name: 'F', blocks: [] }] }, /paletteFolder entry/],
      ['paletteFolders bad block', { paletteFolders: [{ id: '1', name: 'F', blocks: { B: { name: '', basePoint: { x: 0, y: 0 }, entities: [] } } }] }, /block inside/],
      ['customProperties non-object', { customProperties: [] }, /customProperties/],
      ['customProperties bad entry', { customProperties: { '   ': 'val' } }, /customProperties entry/],
    ];

    for (const [label, patch, errRe] of cases) {
      expect(() => deserializeProject(wrap(patch)), label).toThrow(errRe);
    }

    // Too many customProperties entries is rejected.
    const tooMany: Record<string, string> = {};
    for (let i = 0; i < CUSTOM_PROPERTY_MAX_COUNT + 1; i++) tooMany[`k${i}`] = 'v';
    expect(() => deserializeProject(wrap({ customProperties: tooMany }))).toThrow(/too many entries/);
  });
});
