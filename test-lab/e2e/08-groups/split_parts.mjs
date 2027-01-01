// test-lab/e2e/08-groups/split_parts.mjs
// Per-feature-group Suite 08 L3 real-user workflow test for Split Parts Studio (SPLITPARTS).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * Minimal standard ZIP archive reader (supports Stored method 0 & Deflate method 8)
 * so Suite 08 can inspect exact exported `.dxf` & `parts_bom.csv` contents on disk.
 */
function parseZipBuffer(buf) {
  const entries = new Map();
  // Locate End of Central Directory record (PK\x05\x06) scanning backwards
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP archive: EOCD signature not found');
  const cdEntryCount = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < cdEntryCount; idx++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory header at offset ${cdOffset}`);
    }
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local header for "${name}" at offset ${localHeaderOffset}`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data) throw new Error(`Unsupported ZIP compression method ${method} for "${name}"`);
    entries.set(name, data);
  }
  return entries;
}

/** Extract DXF group code/value pairs from an ASCII DXF string. */
function parseDxfPairs(dxfText) {
  const lines = dxfText.replace(/\r\n/g, '\n').split('\n');
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) continue;
    pairs.push([code, lines[i + 1]]);
  }
  return pairs;
}

/** Extract $CUSTOMPROPERTYTAG/$CUSTOMPROPERTY map and entity geometry bounds from a DXF string. */
function inspectExportedDxf(dxfText) {
  const pairs = parseDxfPairs(dxfText);
  let acadVer = '';
  const customProperties = {};
  let pendingTag = null;
  let inEntities = false;
  let currentEntity = null;
  const entityCounts = {};
  const lwVertices = [];
  const circles = [];

  const flushEntity = () => {
    if (!currentEntity) return;
    entityCounts[currentEntity.type] = (entityCounts[currentEntity.type] || 0) + 1;
    if (currentEntity.type === 'CIRCLE') {
      circles.push({ x: currentEntity.cx, y: currentEntity.cy, r: currentEntity.r });
    }
    currentEntity = null;
  };

  for (let i = 0; i < pairs.length; i++) {
    const [code, val] = pairs[i];
    if (code === 9 && val.trim() === '$ACADVER' && i + 1 < pairs.length && pairs[i + 1][0] === 1) {
      acadVer = pairs[i + 1][1].trim();
    }
    if (code === 9 && val.trim() === '$CUSTOMPROPERTYTAG' && i + 1 < pairs.length && pairs[i + 1][0] === 1) {
      pendingTag = pairs[i + 1][1];
    } else if (code === 9 && val.trim() === '$CUSTOMPROPERTY' && i + 1 < pairs.length && pairs[i + 1][0] === 1) {
      if (pendingTag !== null) {
        customProperties[pendingTag] = pairs[i + 1][1];
        pendingTag = null;
      }
    }

    if (code === 2 && val.trim() === 'ENTITIES') {
      inEntities = true;
      continue;
    }
    if (inEntities && code === 0 && val.trim() === 'ENDSEC') {
      flushEntity();
      inEntities = false;
      continue;
    }
    if (!inEntities) continue;

    if (code === 0) {
      flushEntity();
      currentEntity = { type: val.trim(), cx: 0, cy: 0, r: 0, lastX: null };
      continue;
    }
    if (!currentEntity) continue;
    if (currentEntity.type === 'LWPOLYLINE') {
      if (code === 10) currentEntity.lastX = Number.parseFloat(val);
      else if (code === 20 && currentEntity.lastX !== null) {
        lwVertices.push({ x: currentEntity.lastX, y: Number.parseFloat(val) });
        currentEntity.lastX = null;
      }
    } else if (currentEntity.type === 'CIRCLE') {
      if (code === 10) currentEntity.cx = Number.parseFloat(val);
      else if (code === 20) currentEntity.cy = Number.parseFloat(val);
      else if (code === 40) currentEntity.r = Number.parseFloat(val);
    }
  }

  return { acadVer, customProperties, entityCounts, lwVertices, circles };
}

// Synthetic shop drawing. The layer-0 variant exercises the same topology without a naming convention.
function customerSheetDxf(frameLayer, {
  titleLayer = frameLayer, titleTextLayer = titleLayer, singlePart = false, interiorNote = false,
  openTitle = false, frameState = 'visible', frameStateLayer = frameLayer, partsList = false,
  minimalTitle = false, smallBlanks = false, roundBlankWithMargins = false, roundBlankCustom = false,
  standalonePlate = false, stackedCorner = false, looseEdgeRows = false, productionTitle = false, frameTip = false,
  detachedPartsList = false, marginRows = false,
} = {}) {
  const layers = [...new Set(['0', frameLayer, titleLayer, titleTextLayer, 'LABELS'])];
  const rect = (layer, x1, y1, x2, y2) => [
    0, 'LWPOLYLINE', 8, layer, 90, 4, 70, 1, 10, x1, 20, y1, 10, x2, 20, y1, 10, x2, 20, y2, 10, x1, 20, y2,
  ];
  const text = (x, y, value, layer = 'LABELS') => [0, 'TEXT', 8, layer, 10, x, 20, y, 40, 4, 1, value];
  const tableStroke = (x1, y1, x2, y2) => detachedPartsList === 'merged-polylines'
    ? [0, 'LWPOLYLINE', 8, titleLayer, 90, 2, 70, 0, 10, x1, 20, y1, 10, x2, 20, y2]
    : [0, 'LINE', 8, titleLayer, 10, x1, 20, y1, 11, x2, 21, y2];
  const plainSheet = smallBlanks || roundBlankWithMargins || roundBlankCustom || standalonePlate ||
    stackedCorner || looseEdgeRows || productionTitle || frameTip || detachedPartsList || marginRows;
  const titleGeometry = plainSheet ? [] : openTitle ? [
    0, 'LWPOLYLINE', 8, titleLayer, 90, 4, 70, 0,
    10, 200, 20, -110, 10, 200, 20, -65, 10, 200, 20, -25, 10, 340, 20, -25,
    0, 'LINE', 8, titleLayer, 10, 200, 20, -25, 11, 200, 21, -10,
  ] : [
    ...rect(titleLayer, 200, -91, 330, minimalTitle ? -28 : -51),
    0, 'LINE', 8, titleLayer, 10, 200, 20, -71, 11, 330, 21, -71,
  ];
  const titleText = plainSheet ? [] : openTitle ? [
    ...text(225, -36, 'Materiale: S235', titleTextLayer),
    ...text(225, -48, 'Tykkelse: 8 mm', titleTextLayer),
    ...text(225, -60, 'Antal: 1', titleTextLayer),
  ] : [
    ...text(210, -62, minimalTitle ? 'Materiale: S235' : 'Kunde: Testfirma', titleTextLayer),
    ...text(210, -83, partsList ? 'Maskinstel' : 'Skala 1:1', titleTextLayer),
  ];
  const cuttingGeometry = standalonePlate === 'paper' ? [
    ...rect('RAMME', 0, 0, 420, 297),
    0, 'CIRCLE', 8, 'RAMME', 10, 53, 20, 26, 40, 10,
    0, 'LINE', 8, 'RAMME', 10, 28, 20, 34, 11, 46, 21, 52,
  ] : standalonePlate ? [
    ...rect('RAMME', 20, 215, 120, 275), ...rect('RAMME', 68, 238, 78, 248),
    0, 'LINE', 8, 'RAMME', 10, 28, 20, 250, 11, 46, 21, 268,
    ...text(52, 248, 'Pos 7 Plade S235 5mm 2 stk'),
  ] : roundBlankWithMargins ? [
    ...rect(titleLayer, -35, -105, 335, 115),
    0, 'CIRCLE', 8, '0', 10, -1, 20, 40, 40, 25,
    ...text(-31, 6, 'Pos 1 Skive S235 5mm 4 stk'),
  ] : roundBlankCustom ? [
    0, 'CIRCLE', 8, frameLayer, 10, 130, 20, 145, 40, 12,
    ...text(120, 126, 'Pos 1 Skive S235 5mm 2 stk'),
    ...text(26, 279, 'Pos 1 laserskaeres'),
  ] : looseEdgeRows ? [
    ...rect('0', 324, 69, 384, 109),
    ...text(334, 60, 'Pos 1 Lasche S235 5mm 2 stk'),
    ...text(388, 95, 'Pos 1 Sheet row S355 8mm 4 stk'),
    ...text(388, 77, 'Pos 2 Sheet row S355 8mm 4 stk'),
    ...text(388, 98, 'Part No. AB-4711'),
    ...text(30, 265, 'Pos 1 - 2 laserskaeres'),
  ] : stackedCorner ? [
    ...rect('RAMME', 300, 5, 400, 65), ...rect('RAMME', 368, 28, 378, 38),
    0, 'LINE', 8, 'RAMME', 10, 308, 20, 40, 11, 326, 21, 58,
    ...text(320, 52, 'Part No. 7'), ...text(320, 68, 'S235 5mm 2 stk'),
  ] : productionTitle || frameTip ? [
    ...rect('0', 40, 150, 140, 210), ...text(45, 140, 'Pos 1 Plade S235 5mm 2 stk'),
    ...(productionTitle ? [
      ...rect('0', 300, 5, 415, 65),
      0, 'MTEXT', 8, 'LABELS', 10, 305, 20, 55, 40, 3, 41, 95, 71, 1, 1,
      'Part No. 4711\\PMaterial: S235\\PThickness: 5 mm\\PQty: 4\\PFinish: powder coat',
    ] : [0, 'CIRCLE', 8, '0', 10, 250, 20, 160, 40, 30]),
  ] : marginRows === 'table' ? [
    ...rect('0', 98, 100, 198, 160), ...text(108, 125, 'Pos 1 Lasche S235 5mm 2 stk'),
    ...text(8, 130, 'Pos 1 Mounting plate'), ...text(8, 122, 'Pos 2 Support bracket'), ...text(8, 114, 'Pos 3 Gusset stiffener'),
  ] : marginRows === 'distant' ? [
    ...rect('0', 45, 50, 225, 230), ...text(10, 140, 'Pos 1 Plade S235 5mm 2 stk'),
    ...text(10, 20, 'Pos 9 Sheet row'),
  ] : marginRows === 'corner' ? [
    ...rect('0', 40, 8, 140, 68), ...text(8, 20, 'Pos 1 Plade S235 5mm 2 stk'),
  ] : marginRows === 'below' ? [
    ...rect('0', 20, 40, 80, 100), ...text(6, 22, 'Pos 1 Lasche S235 5mm 2 stk'),
  ] : marginRows === 'right' ? [
    ...rect('0', 260, 5, 360, 65), ...text(375, 10, 'Pos 1 Plade S235 5mm 2 stk'),
  ] : marginRows === 'small' ? [
    ...rect('0', 60, 120, 105, 150), ...text(65, 132, 'Pos 1 Plade S235 5mm 2 stk'),
    ...text(8, 82, 'Pos 1 Sheet row'), ...text(8, 64, 'Pos 2 Sheet row'),
  ] : marginRows === 'selected' ? [
    ...rect('0', 45, 100, 125, 120), ...text(10, 108, 'Pos 1 Beslag S235 5mm 2 stk'),
    ...rect('0', 45, 125, 125, 145), ...text(10, 133, 'Pos 2 Vinkel S235 5mm 4 stk'),
  ] : detachedPartsList === 'filtered' ? [
    ...rect('0', 175, 10, 275, 70), ...text(180, 35, 'Pos 1 Plade S235 5mm 2 stk'),
  ] : detachedPartsList === 'neighbor' ? [
    ...rect('0', 300, 150, 380, 200), ...text(300, 137, 'Pos 1 Plade S235 5mm 2 stk'),
  ] : detachedPartsList ? [
    ...rect('0', 65, 70, 165, 130), ...text(70, 58, 'Pos 1 Plade S235 5mm 2 stk'),
  ] : smallBlanks ? [
    ...rect('0', 25, 129, 85, 169), ...text(30, 120, 'Pos 1 Lasche S235 3mm 2 stk'),
    ...rect('0', 125, 129, 185, 169),
  ] : [
    ...rect('0', 0, 0, 120, 80),
    0, 'CIRCLE', 8, '0', 10, 60, 20, 40, 40, 10,
    ...text(5, -18, singlePart ? 'Pos 101 Bundplade S355 2,5mm 1 stk BORES M8' : 'Pos.101 - Bundplade - S355 8mm - 4 stk - Bukkes'),
    ...(interiorNote ? text(10, 15, 'NOTE: DRILL THIS PART ONLY') : []),
    ...(singlePart ? [] : [
      ...rect(openTitle ? frameLayer : '0', 220, 0, 300, 60),
      ...(openTitle ? text(260, 30, 'Part No. 102 AISI 304 3mm 2 pcs') : text(225, -18, 'Pos 102 - AISI 304 3mm - 2 pcs')),
    ]),
    ...(openTitle ? rect(frameLayer, 228, 3, 238, 13) : []),
  ];
  const lines = [
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, layers.length,
    ...layers.flatMap((layer) => [0, 'LAYER', 2, layer,
      70, layer === frameStateLayer && frameState === 'frozen' ? 1 : 0,
      62, layer === frameStateLayer && frameState === 'off' ? -7 : 7, 6, 'CONTINUOUS']),
    0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
    ...(standalonePlate ? [] : roundBlankCustom ? rect(frameLayer, 20, 10, 410, 287) :
      stackedCorner || looseEdgeRows || productionTitle || frameTip || detachedPartsList || marginRows
        ? rect(frameLayer, 0, 0, looseEdgeRows ? 400 : 420, looseEdgeRows ? 277 : 297) :
        rect(frameLayer, -40, -110, smallBlanks ? 380 : 340, smallBlanks ? 187 : 120)),
    ...titleGeometry,
    ...titleText,
    ...(partsList ? [
      ...text(210, -54, 'Part No. AB-4711', titleTextLayer),
      ...rect(titleLayer, 200, -51, 330, -21),
      ...text(210, -29, 'Betegnelse Materiale Antal', titleTextLayer),
      ...text(210, -39, 'Pos 9 Lasche S235 3mm 6 stk', titleTextLayer),
    ] : []),
    ...(detachedPartsList === 'filtered' ? [
      ...rect(titleLayer, 287, 0, 420, 60), ...text(294, 46, 'Drawing No: 4711'),
      ...text(294, 34, 'Material: S355'), ...text(294, 22, 'Pos 9 Arkraekke S355 8mm 4 stk'),
    ] : ['tall', 'into-title'].includes(detachedPartsList) ? [
      ...rect(titleLayer, 287, 0, 411, 60), ...text(292, 45, 'Drawing No: 4711'), ...text(292, 33, 'Scale: 1:1'),
      ...Array.from({ length: 4 }, (_, index) => (detachedPartsList === 'tall' ? 82 : 68) + 8 * index)
        .flatMap((y) => [0, 'LINE', 8, titleLayer, 10, 287, 20, y, 11, 411, 21, y]),
      ...(detachedPartsList === 'into-title' ? [300, 350, 387].flatMap((x) =>
        [0, 'LINE', 8, titleLayer, 10, x, 20, 30, 11, x, 21, 92]) : []),
      ...text(294, 62, 'Pos. Betegnelse Materiale Antal'),
      ...Array.from({ length: 3 }, (_, index) => text(294,
        (detachedPartsList === 'tall' ? 84 : 70) + 8 * index, `Pos ${index + 2} Arkraekke S355 8mm 4 stk`)).flat(),
    ] : ['cells', 'tall-blank-cells', 'merged-cells', 'merged-polylines', 'merged-body',
      'merged-body-with-cut', 'merged-body-with-extended-column'].includes(detachedPartsList) ? [
      ...Array.from({ length: 10 }, (_, index) =>
        detachedPartsList === 'tall-blank-cells' && index === 0 ? 90 : 100 + 10 * index).flatMap((y) =>
        [[287, 300], [300, 350], [350, 387], [387, 411]]
          .filter(([start]) => !detachedPartsList.startsWith('merged-body') || start !== 300 || (y !== 140 && y !== 150))
          .flatMap(([start, end]) => tableStroke(start, y, end, y))),
      ...[300, 350, 387].flatMap((x) => Array.from({ length: ['merged-cells', 'merged-polylines'].includes(detachedPartsList) ? 8 : 9 },
        (_, index) => 100 + 10 * index)
        .filter((y) => detachedPartsList !== 'merged-body-with-extended-column' || x !== 350 || y !== 180)
        .flatMap((y) => tableStroke(x, detachedPartsList === 'tall-blank-cells' && y === 100 ? 90 : y, x, y + 10))),
      ...(detachedPartsList === 'merged-body-with-cut' ? [
        ...tableStroke(315, 143, 335, 143), ...tableStroke(335, 143, 335, 157),
        ...tableStroke(335, 157, 315, 157), ...tableStroke(315, 157, 315, 143),
      ] : []),
      ...(detachedPartsList === 'merged-body-with-extended-column' ? tableStroke(350, 95, 350, 100) : []),
      ...text(294, 183, 'Pos. Betegnelse Materiale Antal'),
      ...Array.from({ length: detachedPartsList === 'tall-blank-cells' ? 7 : 8 },
        (_, index) => text(294, 173 - 10 * index, `Pos ${index + 2} Arkraekke S355 8mm 4 stk`)).flat(),
    ] : ['columns', 'bottom', 'blank', 'template', 'tall-blank'].includes(detachedPartsList) ? [
      ...Array.from({ length: 10 }, (_, index) =>
        detachedPartsList === 'tall-blank' && index === 0 ? 90 : 100 + 10 * index).flatMap((y) =>
        [0, 'LINE', 8, titleLayer, 10, 287, 20, y, 11, 411, 21, y]),
      ...(['columns', 'blank', 'tall-blank'].includes(detachedPartsList) ? [300, 350, 387].flatMap((x) =>
        [0, 'LINE', 8, titleLayer, 10, x, 20, detachedPartsList === 'tall-blank' ? 90 : 93, 11, x, 21, 204]) : []),
      ...text(294, detachedPartsList === 'bottom' ? 103 : 183, 'Pos. Betegnelse Materiale Antal'),
      ...Array.from({ length: detachedPartsList === 'template' ? 3 : detachedPartsList === 'tall-blank' ? 7 : 8 }, (_, index) => index)
        .filter((index) => detachedPartsList !== 'blank' || index !== 3)
        .flatMap((index) => text(294,
          detachedPartsList === 'bottom' ? 113 + 10 * index : 173 - 10 * index, `Pos ${index + 2} Arkraekke S355 8mm 4 stk`)),
    ] : detachedPartsList ? [
      ...(detachedPartsList === 'closed' ? rect(titleLayer, 287, 72, 411, 142) : []),
      0, 'LINE', 8, titleLayer, 10, 287, 20, 120, 11, detachedPartsList === 'flush-offset' ? 420 : 411, 21, 120,
      0, 'LINE', 8, titleLayer, 10, detachedPartsList === 'offset' ? 287.0008 : 287, 20, 101,
      11, detachedPartsList === 'flush-offset' ? 420.0008 : 411, 21, 101,
      ...text(294, 128, 'Pos. Betegnelse Materiale Antal'),
      ...text(294, 108, 'Pos 1 Arkraekke S355 8mm 4 stk'),
      ...text(294, 90, 'Pos 2 Arkraekke S355 8mm 4 stk'),
    ] : []),
    ...(openTitle ? [0, 'LINE', 8, frameLayer, 10, 240, 20, 20, 11, 280, 21, 40] : []),
    ...(roundBlankWithMargins || roundBlankCustom || standalonePlate || stackedCorner || looseEdgeRows ||
      productionTitle || frameTip || detachedPartsList || marginRows
      ? [] : smallBlanks ? text(20, 175, 'Pos 1, 2 laserskaeres') : [
      ...text(245, -49, 'ALLE KANTER AFGRATES'), ...text(8, -30, 'MATERIALE S235 8 MM'),
    ]),
    ...cuttingGeometry,
    0, 'ENDSEC', 0, 'EOF',
  ];
  return Buffer.from(lines.join('\n') + '\n');
}

// Bar-stock sheet like a real angle-iron cut list: five long bars plus two tiny parts that are
// barely visible when the whole sheet is fitted (D2D-20261211-1741E0: "zoom to the selected row").
function barStockSheetDxf() {
  const rect = (x1, y1, x2, y2) => [
    0, 'LWPOLYLINE', 8, '0', 90, 4, 70, 1, 10, x1, 20, y1, 10, x2, 20, y1, 10, x2, 20, y2, 10, x1, 20, y2,
  ];
  const text = (x, y, value) => [0, 'TEXT', 8, 'LABELS', 10, x, 20, y, 40, 20, 1, value];
  const bars = [1000, 1800, 2400, 3000, 3600].flatMap((length, index) => [
    ...rect(0, -300 * index, length, -300 * index + 40),
    ...text(0, -300 * index - 60, `Pos ${index + 1} Vinkel S235 5mm ${index + 2} stk`),
  ]);
  const lines = [
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 2,
    0, 'LAYER', 2, '0', 70, 0, 62, 7, 6, 'CONTINUOUS',
    0, 'LAYER', 2, 'LABELS', 70, 0, 62, 7, 6, 'CONTINUOUS',
    0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
    ...bars,
    ...rect(0, -1500, 40, -1450), ...text(0, -1540, 'Pos 6 Lasche S235 5mm 8 stk'),
    ...rect(400, -1500, 500, -1450), 0, 'CIRCLE', 8, '0', 10, 450, 20, -1475, 40, 8,
    ...text(400, -1540, 'Pos 7 Flange S235 5mm 4 stk'),
    0, 'ENDSEC', 0, 'EOF',
  ];
  return Buffer.from(lines.join('\n') + '\n');
}

/** Synthetic 45-plate sheet (long parts list) — no customer data. */
function longPlateSheetDxf(count = 45) {
  const rect = (x1, y1, x2, y2) => [
    0, 'LWPOLYLINE', 8, '0', 90, 4, 70, 1, 10, x1, 20, y1, 10, x2, 20, y1, 10, x2, 20, y2, 10, x1, 20, y2,
  ];
  const entities = [];
  for (let i = 0; i < count; i++) {
    const x = (i % 9) * 260;
    const y = -Math.floor(i / 9) * 220;
    entities.push(...rect(x, y, x + 120 + (i % 3) * 40, y + 80));
    entities.push(0, 'TEXT', 8, 'LABELS', 10, x, 20, y - 30, 40, 12, 1, `Pos ${201 + i} Plate S355 5mm ${(i % 9) + 1} stk`);
  }
  const lines = [
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 2,
    0, 'LAYER', 2, '0', 70, 0, 62, 7, 6, 'CONTINUOUS',
    0, 'LAYER', 2, 'LABELS', 70, 0, 62, 7, 6, 'CONTINUOUS',
    0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
    ...entities,
    0, 'ENDSEC', 0, 'EOF',
  ];
  return Buffer.from(lines.join('\n') + '\n');
}

/** Synthetic sheet: a plate drawn as four LINEs whose corner stops 0.2 mm short, with a hole, next to a closed plate. */
function gapPlateSheetDxf() {
  const line = (x1, y1, x2, y2) => [0, 'LINE', 8, '0', 10, x1, 20, y1, 11, x2, 21, y2];
  const lines = [
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 2,
    0, 'LAYER', 2, '0', 70, 0, 62, 7, 6, 'CONTINUOUS',
    0, 'LAYER', 2, 'LABELS', 70, 0, 62, 7, 6, 'CONTINUOUS',
    0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
    ...line(0, 0, 200, 0), ...line(200, 0, 200, 100), ...line(200, 100, 0, 100), ...line(0, 100, 0, 0.2),
    0, 'CIRCLE', 8, '0', 10, 100, 20, 50, 40, 10,
    0, 'TEXT', 8, 'LABELS', 10, 0, 20, -30, 40, 12, 1, 'Pos 8 Plade S235 5mm 2 stk',
    0, 'LWPOLYLINE', 8, '0', 90, 4, 70, 1, 10, 300, 20, 0, 10, 420, 20, 0, 10, 420, 20, 80, 10, 300, 20, 80,
    0, 'TEXT', 8, 'LABELS', 10, 300, 20, -30, 40, 12, 1, 'Pos 9 Lasche S235 5mm 4 stk',
    0, 'ENDSEC', 0, 'EOF',
  ];
  return Buffer.from(lines.join('\n') + '\n');
}

export default {
  id: 'split_parts',
  title: 'Split Parts Studio: Preview Ribbon, Verb/Noun-First, Exact ZIP/DXF/BOM Disk Verification, Open Tabs, DWG Safeguard, Cleanup & Undo',
  commands: ['SPLITPARTS'],
  async run(ctx) {
    // Open with Preview enabled (enablePreview: true) since Split Parts is a Preview feature gated behind Settings -> Show Preview Features.
    const width = Number(process.env.SPLIT_PARTS_VIEWPORT) || 1280;
    const height = width >= 2560 ? 1440 : width >= 1920 ? 1080 : 720;
    const { page, context, guards } = await ctx.openWorkflowPage({ enablePreview: true, viewport: { width, height } });
    const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, clickRibbonTool, waitRaf, inspectOpenModalForDeadEnd } = ctx;
    const capture = async (label) => {
      const directory = process.env.SPLIT_PARTS_EVIDENCE_DIR;
      if (!directory) return;
      fs.mkdirSync(directory, { recursive: true });
      await page.screenshot({ path: path.join(directory, `${width}-${label}.png`) });
    };
    // The open message counts the layers the Layers panel lists. An opened file keeps exactly its own layers: Desk2D adds
    // no DEFPOINTS or other starter layer it did not have (gns-lag-blokke-01). `fileLayers` is the sheet's own count.
    const openedLine = (name, entities, fileLayers) => `Opened "${name}" (${entities} entities, ${fileLayers} layers).`;
    const openSheet = (name, frameLayer, options) => page.getByTestId('file-open-input').setInputFiles({
      name, mimeType: 'application/dxf', buffer: customerSheetDxf(frameLayer, options),
    });
    const inspectCheckLayout = async (selector) => {
      const issues = await page.locator(selector).evaluateAll((labels) => labels.flatMap((label) => {
        const input = label.querySelector('input');
        const caption = input?.nextElementSibling;
        if (!input || !caption) return [];
        const control = input.getBoundingClientRect();
        const copy = caption.getBoundingClientRect();
        return control.right <= copy.left + 1 && control.bottom > copy.top && copy.bottom > control.top
          ? [] : [caption.textContent];
      }));
      assert(issues.length === 0, `Controls must align beside their visible labels: ${issues.join(', ')}`);
    };

    try {
      await startBlankViaRibbon(page);

      // Step 1: Core Ribbon reachability + Verb-First on blank drawing (zero dead-end modal + Esc cancel)
      await recordStep('Split Parts Studio', 'Ribbon Output -> Split Parts (Core mode)', 'Verb-First (0 selection / blank)', async () => {
        await clickRibbonTab(page, 'Output');
        const splitBtn = page.locator('.cad-ribbon-strip .cad-tool-btn', { hasText: /^Split Parts$/i }).first();
        await splitBtn.waitFor({ state: 'visible', timeout: 4000 });
        const cmdAttr = await splitBtn.getAttribute('data-ribbon-cmd');
        assert(cmdAttr === 'SPLITPARTS', `Expected Split Parts Ribbon button data-ribbon-cmd="SPLITPARTS", got "${cmdAttr}"`);
        await splitBtn.click();
        await page.waitForSelector('[data-testid="split-parts-dialog"]', { timeout: 5000 });

        const modalInfo = await inspectOpenModalForDeadEnd(page);
        assert(modalInfo.open && !modalInfo.isDeadEnd, `Verb-first blank Split Parts modal was flagged as dead-end: ${JSON.stringify(modalInfo)}`);
        assert(await page.locator('[data-testid="split-empty-state"]').isVisible(), 'Expected empty-state guidance on blank drawing');
        const loadBtn = page.locator('[data-testid="split-load-files-cta"]');
        assert(await loadBtn.isVisible() && !(await loadBtn.isDisabled()), 'Expected enabled Load CAD File(s) escape hatch on blank drawing');
        assert(await page.getByRole('heading', { name: 'Split Parts', exact: true }).isVisible(), 'Studio title must match the Ribbon command');
        await capture('01-blank');

        // Esc cancels cleanly without leaving any modal behind
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-parts-dialog"]'), null, { timeout: 4000 });
        return 'Core Ribbon button visible (SPLITPARTS), blank verb-first modal non-dead-end with Load CAD File(s) CTA, Esc closes cleanly';
      });

      // Step 2: Build realistic 2-part customer sheet (with bolt hole, BORDER frame, DK/EN labels) + CLI entry + DWG metadata safeguard
      await recordStep('Split Parts Studio', 'CLI SPLITPARTS + Tab 3 DWG Safeguard', 'Border Peel + Actionable Error Guidance', async () => {
        await openSheet('Customer Sheet.dxf', 'RAMME');
        await page.getByText(openedLine('Customer Sheet.dxf', 12, 3), { exact: true }).last().waitFor({ state: 'attached' });

        // Launch via CLI SPLITPARTS command
        await submitCli(page, 'SPLITPARTS');
        await page.waitForSelector('[data-testid="split-parts-dialog"]', { timeout: 5000 });
        await page.waitForSelector('[data-testid="split-part-row-1"]', { timeout: 5000 });
        await page.waitForSelector('[data-testid="split-part-row-2"]', { timeout: 5000 });

        const countText = await page.locator('[data-testid="split-part-count-pill"]').innerText();
        assert(/2\s*(part|emne)/i.test(countText), `Expected 2 parts detected (with BORDER frame peeled), got "${countText}"`);

        const listText = await page.locator('[data-testid="split-parts-list"]').innerText();
        assert(
          listText.includes('101_Bundplade_S355_8mm_4x.dxf') && listText.includes('102_AISI_304_3mm_2x.dxf'),
          `Parsed part metadata/filenames missing in list: ${listText.slice(0, 240)}`,
        );
        assert(await page.getByRole('checkbox', { name: /Ignore title block/i }).isChecked(), 'Title block must be visibly ignored');
        const plate = page.locator('.split-svg-part[aria-label="Part #1: 101 Bundplade"]');
        assert(await plate.isVisible() && await plate.locator('polyline[stroke-opacity="1"]').count() === 2,
          'The visible map must show the plate contour and hole as separate strokes');
        assert(await page.locator('.split-svg-frame', { has: page.locator('title', { hasText: /^Title block$/ }) })
          .locator('rect[stroke-dasharray][fill="none"]').count() === 1, 'The map must outline the title block separately from cutting geometry');
        const sheetNotesButton = page.getByRole('button', { name: 'Sheet Notes (2)', exact: true });
        const labelFits = await sheetNotesButton.evaluate((button) => {
          const buttonBounds = button.getBoundingClientRect();
          const label = document.createRange();
          label.selectNodeContents(button);
          const lines = [...label.getClientRects()];
          return lines.length === 1 && lines[0].bottom <= buttonBounds.bottom && lines[0].right <= buttonBounds.right;
        });
        assert(labelFits, 'The Sheet Notes label must fit on one line inside its button');
        await sheetNotesButton.click();
        const note = page.locator('.split-text-item-unassigned', { hasText: 'ALLE KANTER AFGRATES' });
        const materialNote = page.locator('.split-text-item-unassigned', { hasText: 'MATERIALE S235 8 MM' });
        assert(await note.getByRole('button', { name: 'All', exact: true }).isVisible(), 'Sheet note must appear unassigned with an explicit Apply to All action');
        assert(await materialNote.isVisible(), 'Detached sheet material heading must stay unassigned');
        assert(await page.locator('.split-unassigned-hdr').evaluate((header) => document.activeElement === header),
          'Sheet Notes shortcut must take keyboard focus to the drawer');
        assert(!listText.includes('Kunde: Testfirma'), 'Title block text leaked into the part list');
        await inspectCheckLayout('.split-map-toolbar .split-inline-check, .split-frame-chip');
        await capture('02-parts');

        await page.getByTestId('split-tab-rules').click();
        await inspectCheckLayout('.split-settings-panel .split-inline-check');
        await capture('03-rules');
        const frameLayer = page.locator('.split-layer-chip', { hasText: 'RAMME' });
        await frameLayer.click();
        await page.getByTestId('split-tab-parts').click();
        assert(await note.isVisible() && await materialNote.isVisible(), 'Excluding the frame layer must not attach either note to a cutting part');
        await page.getByTestId('split-tab-rules').click();
        await frameLayer.click();

        // Trigger DWG metadata-loss safeguard: switch to Tab 3, pick DWG, disable BOM CSV -> alert must appear across tabs with 1-click fix!
        await page.locator('[data-testid="split-tab-export"]').click();
        await inspectCheckLayout('.split-radio-card, .split-settings-panel .split-inline-check');
        await capture('04-export');
        await page.locator('[data-testid="split-export-format"]').selectOption('dwg');
        const bomCheckbox = page.locator('.split-check-grid input[type="checkbox"]').first();
        if (await bomCheckbox.isChecked()) await bomCheckbox.uncheck();
        const manifestCheckbox = page.locator('.split-check-grid input[type="checkbox"]').nth(1);
        if (await manifestCheckbox.isChecked()) await manifestCheckbox.uncheck();

        // Switch back to Tab 1 and verify the global DWG safeguard banner stays visible above the footer!
        await page.locator('[data-testid="split-tab-parts"]').click();
        const dwgAlert = page.locator('[data-testid="split-dwg-dataloss-bar"]');
        await dwgAlert.waitFor({ state: 'visible', timeout: 4000 });
        // Click 1-click remediation ("Switch to DXF") and confirm banner clears
        await dwgAlert.locator('button.btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-dwg-dataloss-bar"]'), null, { timeout: 3000 });

        // Re-enable BOM CSV on Tab 3 for ZIP export verification
        await page.locator('[data-testid="split-tab-export"]').click();
        if (!(await bomCheckbox.isChecked())) await bomCheckbox.check();

        return 'CLI SPLITPARTS detected 2 parts + peeled BORDER frame; DWG metadata-loss banner visible across tabs with 1-click DXF remediation';
      });

      // Step 3: Custom free property field (KundeProvenu) + exact ZIP export & on-disk DXF/BOM verification
      await recordStep('Split Parts Studio', 'Tab 3 Custom Field -> Export ZIP', 'Exact On-Disk DXF + BOM CSV Verification', async () => {
        await page.locator('[data-testid="split-free-field-name"]').fill('KundeProvenu');
        await page.locator('[data-testid="split-free-field-template"]').fill('{material} {thickness} | {qty}x | {remainder}');
        await page.locator('[data-testid="split-filename-template"]').fill('{part}_{material}_{qty}x');
        await waitRaf(page);

        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.locator('[data-testid="split-export-zip-btn"]').click(),
        ]);
        const zipPath = await download.path();
        assert(zipPath && fs.existsSync(zipPath), `Expected downloaded ZIP file on disk, got "${zipPath}"`);
        const zipEntries = parseZipBuffer(fs.readFileSync(zipPath));
        const names = Array.from(zipEntries.keys()).sort();

        assert(zipEntries.has('101_Bundplade_S355_4x.dxf'), `Missing descriptive part filename in ZIP: ${JSON.stringify(names)}`);
        assert(zipEntries.has('102_AISI_304_2x.dxf'), `Missing 102_AISI_304_2x.dxf in ZIP: ${JSON.stringify(names)}`);
        assert(names.filter((name) => name.endsWith('.dxf')).length === 2, `Unexpected cutting files: ${names.join(', ')}`);
        const bomEntryName = names.find((n) => n === 'parts_bom.csv' || n.endsWith('_parts_bom.csv'));
        assert(bomEntryName, `Missing *_parts_bom.csv in ZIP: ${JSON.stringify(names)}`);

        // Inspect Part 101 DXF: AC1024 upgrade, custom properties, LWPOLYLINE + CIRCLE hole at (0,0) origin, zero leaked TEXT entities
        const dxf101 = inspectExportedDxf(zipEntries.get('101_Bundplade_S355_4x.dxf').toString('utf8'));
        assert(dxf101.acadVer === 'AC1024', `Expected AC1024 upgrade for custom properties in Part 101 DXF, got "${dxf101.acadVer}"`);
        assert(dxf101.customProperties.KundeProvenu === 'S355 8mm | 4x | Bukkes', `Unexpected KundeProvenu in Part 101 DXF: ${JSON.stringify(dxf101.customProperties)}`);
        assert(dxf101.customProperties.PartName === '101 Bundplade' && dxf101.customProperties.Material === 'S355' && dxf101.customProperties.Quantity === '4', `Structured properties mismatch in Part 101 DXF: ${JSON.stringify(dxf101.customProperties)}`);
        assert((dxf101.entityCounts.LWPOLYLINE || 0) === 1 && (dxf101.entityCounts.CIRCLE || 0) === 1, `Expected 1 LWPOLYLINE + 1 CIRCLE in Part 101 DXF, got ${JSON.stringify(dxf101.entityCounts)}`);
        assert((dxf101.entityCounts.TEXT || 0) === 0 && (dxf101.entityCounts.MTEXT || 0) === 0, `Source text should be stripped on move-to-property in Part 101 DXF: ${JSON.stringify(dxf101.entityCounts)}`);
        const minX101 = Math.min(...dxf101.lwVertices.map((v) => v.x));
        const minY101 = Math.min(...dxf101.lwVertices.map((v) => v.y));
        const maxX101 = Math.max(...dxf101.lwVertices.map((v) => v.x));
        const maxY101 = Math.max(...dxf101.lwVertices.map((v) => v.y));
        assert(Math.abs(minX101) < 1e-3 && Math.abs(minY101) < 1e-3 && Math.abs(maxX101 - 120) < 1e-3 && Math.abs(maxY101 - 80) < 1e-3, `Part 101 bounds not aligned to (0,0)-(120,80): [${minX101},${minY101}]..[${maxX101},${maxY101}]`);
        assert(dxf101.circles.length === 1 && Math.abs(dxf101.circles[0].x - 60) < 1e-3 && Math.abs(dxf101.circles[0].y - 40) < 1e-3 && Math.abs(dxf101.circles[0].r - 10) < 1e-3, `Part 101 bolt hole mismatch: ${JSON.stringify(dxf101.circles)}`);

        // Inspect Part 102 DXF: translated from world x=220..300 down to origin (0,0)-(80,60)!
        const dxf102 = inspectExportedDxf(zipEntries.get('102_AISI_304_2x.dxf').toString('utf8'));
        assert(dxf102.acadVer === 'AC1024', `Expected AC1024 in Part 102 DXF, got "${dxf102.acadVer}"`);
        assert(dxf102.customProperties.Material === 'AISI 304' && dxf102.customProperties.Thickness === '3mm' && dxf102.customProperties.Quantity === '2', `Part 102 properties mismatch: ${JSON.stringify(dxf102.customProperties)}`);
        const minX102 = Math.min(...dxf102.lwVertices.map((v) => v.x));
        const minY102 = Math.min(...dxf102.lwVertices.map((v) => v.y));
        const maxX102 = Math.max(...dxf102.lwVertices.map((v) => v.x));
        const maxY102 = Math.max(...dxf102.lwVertices.map((v) => v.y));
        assert(Math.abs(minX102) < 1e-3 && Math.abs(minY102) < 1e-3 && Math.abs(maxX102 - 80) < 1e-3 && Math.abs(maxY102 - 60) < 1e-3, `Part 102 not shifted to (0,0)-(80,60): [${minX102},${minY102}]..[${maxX102},${maxY102}]`);

        // Inspect UTF-8 BOM CSV contents
        const bomCsv = zipEntries.get(bomEntryName).toString('utf8');
        assert(bomCsv.startsWith('\uFEFF'), 'parts_bom.csv must start with UTF-8 BOM for Excel');
        assert(bomCsv.split(/\r?\n/, 1)[0].split(';').length > 5, 'The English UI must export a semicolon-delimited CSV for Danish Excel by default');
        assert(bomCsv.includes('101_Bundplade_S355_4x.dxf') && bomCsv.includes('102_AISI_304_2x.dxf') && bomCsv.includes('S355 8mm | 4x | Bukkes'), `BOM CSV missing expected rows/values: ${bomCsv.slice(0, 320)}`);
        assert(!/ALLE KANTER AFGRATES|MATERIALE S235|Testfirma|Skala/.test(bomCsv), 'Title block and unassigned sheet notes must stay out of exported metadata');
        await capture('05-zip-result');

        const delimiter = page.getByLabel(/CSV Delimiter \(Excel\)/);
        await delimiter.selectOption(',');
        const [commaDownload] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('split-export-zip-btn').click(),
        ]);
        const commaCsv = parseZipBuffer(fs.readFileSync(await commaDownload.path())).get(bomEntryName).toString('utf8');
        assert(commaCsv.split(/\r?\n/, 1)[0].split(',').length > 5, 'The explicit comma override must change the on-disk CSV delimiter');

        return 'Two DXFs on disk with clean contours, descriptive filenames and properties. BOM UTF-8 and semicolon-delimited.';
      });

      // Step 4: Open in Tabs -> modal closes (no obscuring overlay) + inspect KundeProvenu in PropertiesPanel
      await recordStep('Split Parts Studio', 'Footer -> Open in Tabs + Properties Panel', 'Visible Result & Custom Properties Panel', async () => {
        const tabsBefore = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
        const origTabIdx = await page
          .locator('.cad-doc-tabs-scroll .doc-tab')
          .evaluateAll((els) => els.findIndex((el) => el.classList.contains('active')));
        assert(origTabIdx >= 0, 'Could not locate active source tab before Open in Tabs');
        await page.locator('[data-testid="split-open-tabs-btn"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="split-parts-dialog"]'), null, { timeout: 6000 });
        await waitRaf(page);

        const tabsAfter = await page.locator('.cad-doc-tabs-scroll .doc-tab').count();
        assert(tabsAfter === tabsBefore + 2, `Expected 2 new tabs opened (${tabsBefore} -> ${tabsBefore + 2}), got ${tabsAfter}`);

        const splitTabDoc = await getActiveDoc(page);
        assert(splitTabDoc.layouts.length === 0, 'Split parts must not create paper viewports');
        assert((await page.locator('.doc-tab.active').innerText()).includes(splitTabDoc.name + '.dxf'),
          'The tab and default DXF name must use the same resolved filename');
        assert(splitTabDoc.customProperties && splitTabDoc.customProperties.KundeProvenu, `Active split part tab missing KundeProvenu custom property: ${JSON.stringify(splitTabDoc.customProperties)}`);
        assert(splitTabDoc.entities.every((e) => e.type !== 'text' && e.type !== 'mtext'), 'Split part tab should not contain stripped source text');

        // Verify Properties panel renders the Drawing Custom Properties section with KundeProvenu visible
        // (At 1280x720 Wave 1A collapses Properties to the left edge rail by default — open it via the rail)
        const propsSection = page.locator('[data-testid="doc-custom-properties"]');
        if (!(await propsSection.isVisible())) {
          const railBtn = page.locator('[data-testid="props-edge-rail"] button');
          if (await railBtn.isVisible()) await railBtn.click();
        }
        await propsSection.waitFor({ state: 'visible', timeout: 4000 });
        const propsText = await propsSection.innerText();
        assert(/KundeProvenu/i.test(propsText), `PropertiesPanel did not render KundeProvenu custom property: "${propsText.slice(0, 180)}"`);
        await capture('06-open-part-tab');

        // Switch back to the exact original multi-part drawing tab
        await page.locator('.cad-doc-tabs-scroll .doc-tab').nth(origTabIdx).click();
        await waitRaf(page);
        const restoredDoc = await getActiveDoc(page);
        assert(restoredDoc.entities.length >= 6, `Expected original 2-part drawing restored (>=6 entities), got ${restoredDoc.entities.length}`);
        return `Opened 2 clean part tabs (${tabsBefore}->${tabsAfter}), modal closed, KundeProvenu verified in PropertiesPanel`;
      });

      // Step 5: Noun-First selection on canvas (select ONLY Part 2 -> scoped split protects unselected Part 1 & its label)
      await recordStep('Split Parts Studio', 'Canvas click Part 2 -> Ribbon Split Parts', 'Noun-First Scoped Selection', async () => {
        await page.keyboard.press('Escape');
        await submitCli(page, 'ZOOM');
        await submitCli(page, 'E');
        await waitRaf(page);

        // Click directly on Part 2's top edge (260, 60) with the mouse
        const ptPart2 = await worldToPagePoint(page, 260, 60);
        await page.mouse.click(ptPart2.x, ptPart2.y);
        await waitRaf(page);
        const selCount = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length);
        assert(selCount === 1, `Expected 1 entity selected after clicking Part 2 edge (260,60), got ${selCount}`);

        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Split Parts$/i);
        await page.waitForSelector('[data-testid="split-parts-dialog"]', { timeout: 5000 });

        const scopedCount = await page.locator('[data-testid="split-part-count-pill"]').innerText();
        assert(/1\s*(part|emne)/i.test(scopedCount), `Expected 1 scoped part in noun-first mode, got "${scopedCount}"`);
        const scopedList = await page.locator('[data-testid="split-parts-list"]').innerText();
        assert(
          /102/.test(scopedList) && /AISI[\s_]*304/i.test(scopedList) && !/101/.test(scopedList),
          `Noun-first scoped list mismatch (must contain only Part 102, never 101): "${scopedList.slice(0, 220)}"`,
        );
        assert(await page.locator('.split-text-item-unassigned').count() === 0,
          'A partial selection must not offer the other part or sheet notes for reassignment');
        assert(/1\s*\/\s*1 text matched/.test(await page.getByTestId('split-parts-dialog').innerText()),
          'Only the selected part label should count');
        const source = page.getByRole('button', { name: 'Active Drawing', exact: true });
        const wrapped = await source.evaluate((button) => getComputedStyle(button).whiteSpace !== 'nowrap');
        assert(!wrapped, 'The Active Drawing source label must stay on one line');
        assert(await page.getByRole('button', { name: 'Selection (1)', exact: true })
          .evaluate(button => getComputedStyle(button).whiteSpace === 'nowrap'), 'Keep the selection count on the same line');
        const card = page.locator('.split-part-card').first();
        await card.locator('.split-input-name').click();
        assert(await card.getAttribute('aria-current') === 'true', 'Editing the name must show its part');
        await page.keyboard.press('Escape');
        assert(!await card.getAttribute('aria-current'), 'Escape must leave the field and the close-up together');
        await page.getByTestId('split-tab-export').click();
        assert(await page.locator('.split-extra-hdr').evaluate(header => {
          const [label, button] = Array.from(header.children, el => el.getBoundingClientRect());
          return button.left - label.right >= 6 || button.top - label.bottom >= 6;
        }), 'Keep space between extra fields and their action');
        await page.getByTestId('split-tab-parts').click();
        const include = card.locator('input[type=checkbox]').first();
        await include.uncheck();
        await include.check();
        await page.getByTestId('split-clean-active-btn').click();
        const preview = page.getByTestId('split-clean-preview');
        assert((await preview.innerText()).includes('Remove the selected parts'), 'Specify which parts are removed');
        await page.keyboard.press('Escape');
        assert(!await preview.isVisible(), 'Escape must cancel removal');
        await page.getByTestId('split-clean-active-btn').click();
        await page.getByTestId('split-parts-dialog').locator('.dock-close').first().click();
        assert(!await preview.isVisible() && await page.getByRole('button', { name: 'Discard & Close' }).isVisible(),
          'Closing must replace the removal prompt without stacking confirmations');
        await page.keyboard.press('Escape');
        await page.getByTestId('split-clean-active-btn').click();
        const selectedChanges = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
        assert(selectedChanges.length === 1 && selectedChanges[0].includes('Pos 102'),
          `The nearby unselected RAMME title box must not be cleaned: ${JSON.stringify(selectedChanges)}`);
        await capture('07-selection');

        const remove = page.getByTestId('split-confirm-clean-btn');
        assert(/Remove parts \(1\).*Geometry: 1.*Texts: 1/.test(await remove.innerText()), 'Removal must count geometry and labels separately');
        const before = (await getActiveDoc(page)).entities;
        await remove.click();
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        const after = (await getActiveDoc(page)).entities;
        const removed = before.filter(e => !after.some(left => left.id === e.id));
        assert(removed.length === 2 && removed.some(e => e.type === 'polyline') && removed.some(e => /Pos 102/.test(e.text)),
          'Only part 102 and its own label should be removed');
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(before), 'Undo must restore the whole selection');
        return 'Mouse-selected Part 2 scoped Split Parts cleanly to 1 part (102, AISI 304) without stealing Part 101';
      });

      // Step 6: Active Drawing Cleanup + single Ctrl+Z Undo restoration
      await recordStep('Split Parts Studio', 'Clean Active Drawing -> Confirm -> Ctrl+Z', 'In-Place Cleanup + Single Undo', async () => {
        await page.keyboard.press('Escape');
        await waitRaf(page);
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Split Parts$/i);
        await page.waitForSelector('[data-testid="split-clean-active-btn"]', { timeout: 5000 });

        const cleanBtn = page.locator('[data-testid="split-clean-active-btn"]');
        assert(!(await cleanBtn.isDisabled()), 'Clean Active Drawing button should be enabled for 2 matched texts');
        await cleanBtn.click();
        const cleanPreview = page.getByTestId('split-clean-preview');
        await cleanPreview.waitFor();
        const changes = await cleanPreview.locator('li').allTextContents();
        assert(changes.length === 2 && changes.every((line) => /Delete.*LABELS.*Pos/i.test(line)), `Preview must list exactly the two removed labels with actions: ${JSON.stringify(changes)}`);
        assert(!/Kunde|Skala|ALLE KANTER|MATERIALE S235/.test(changes.join(' ')), 'Cleanup preview includes protected drawing annotations');
        assert(/Texts only.*Delete: 2.*Move: 0/.test(await cleanBtn.innerText()), 'Whole sheet cleanup must say it changes only texts');
        await capture('08-cleanup-preview');
        await page.locator('[data-testid="split-confirm-clean-btn"]').click();
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        await waitRaf(page);

        const docAfterClean = await getActiveDoc(page);
        const textsAfterClean = docAfterClean.entities.filter((e) => e.type === 'text' || e.type === 'mtext');
        assert(textsAfterClean.length === 4 && textsAfterClean.every((e) => /Kunde|Skala|ALLE KANTER|MATERIALE S235/.test(e.text)), 'Cleanup must preserve the actual title block texts and sheet notes');
        assert(docAfterClean.entities.filter((e) => e.type === 'polyline' && e.closed).length === 4, 'Expected both contours, frame and title block preserved after cleanup');
        assert(docAfterClean.entities.filter((e) => e.type === 'circle').length === 1, 'Expected bolt-hole circle preserved after cleanup');
        assert(
          docAfterClean.customProperties?.SplitPart_01 && /101/.test(docAfterClean.customProperties.SplitPart_01) &&
            docAfterClean.customProperties?.SplitPart_02 && /102/.test(docAfterClean.customProperties.SplitPart_02),
          `Expected SplitPart_01 & SplitPart_02 preserved on source doc, got ${JSON.stringify(docAfterClean.customProperties)}`,
        );
        await capture('09-cleanup-result');

        // Single Ctrl+Z reverts the entire cleanup (restores BOTH text annotations + clears SplitPart_01/02)
        await page.keyboard.press('Control+z');
        await waitRaf(page);
        const docAfterUndo = await getActiveDoc(page);
        const textsAfterUndo = docAfterUndo.entities.filter((e) => e.type === 'text' || e.type === 'mtext');
        assert(textsAfterUndo.length === 6 && textsAfterUndo.filter((e) => /^Pos/.test(e.text)).length === 2, 'One Undo must restore both original labels alongside the protected annotations');
        assert(!docAfterUndo.customProperties?.SplitPart_01 && !docAfterUndo.customProperties?.SplitPart_02, `Expected Ctrl+Z to revert SplitPart_NN custom properties, got ${JSON.stringify(docAfterUndo.customProperties)}`);

        await page.keyboard.press('Control+y');
        await waitRaf(page);
        const docAfterRedo = await getActiveDoc(page);
        assert(JSON.stringify(docAfterRedo.entities) === JSON.stringify(docAfterClean.entities),
          'Redo must remove the same labels and preserve the cutting geometry');
        for (const key of ['SplitPart_01', 'SplitPart_02']) {
          assert(docAfterRedo.customProperties?.[key] === docAfterClean.customProperties[key],
            `Redo must restore the complete ${key} property`);
        }
        return 'Cleaned 2 labels into SplitPart_01/02 and verified the geometry, labels and properties after Undo and Redo';
      });

      await recordStep('Split Parts Studio', 'Open layer-0 DXF → Split Parts → Detection & Rules', 'Layer-0 title block and unsaved profile', async () => {
        await openSheet('Layer Zero Sheet.dxf', '0');
        await page.getByText(openedLine('Layer Zero Sheet.dxf', 12, 2), { exact: true }).last().waitFor({ state: 'attached' });
        await submitCli(page, 'SPLITPARTS');
        assert(/2 parts/.test(await page.getByTestId('split-part-count-pill').innerText()), 'The layer-0 sheet must show exactly two exportable parts');
        const dialog = page.getByTestId('split-parts-dialog');
        const partChecks = dialog.locator('.split-quick-checks');
        await partChecks.getByRole('button', { name: 'None', exact: true }).click();
        assert(await dialog.getByTestId('split-clean-active-btn').isDisabled(), 'Nothing checked must disable removal');
        assert(!await dialog.locator('.split-source-chips').isVisible(), 'A lone source is not a switch');
        await page.keyboard.press('Escape');
        const discard = dialog.getByRole('button', { name: 'Discard & Close', exact: true });
        await discard.waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await discard.waitFor({ state: 'hidden' });
        assert(await dialog.isVisible(), 'Dismissing the warning must preserve the open dialog');
        await partChecks.getByRole('button', { name: 'All', exact: true }).click();
        assert(await dialog.getByTestId('split-clean-active-btn').isEnabled(), 'Selecting all parts must restore cleanup');
        assert(await page.getByRole('checkbox', { name: /Ignore title block/i }).isChecked(), 'The layer-0 title block has to be identified and ignored');
        await page.getByTestId('split-tab-rules').click();
        await page.locator('.split-layer-chip', { hasText: 'LABELS' }).click();
        assert(await page.getByText('Unsaved profile changes', { exact: true }).isVisible(), 'Layer filter changes must show a readable unsaved state');
        await page.keyboard.press('Escape');
        assert(await discard.isVisible(), 'Escape must show the discard confirmation for edited profile settings');
        await capture('10-unsaved-profile');
        await page.keyboard.press('Escape');
        assert(await page.getByTestId('split-parts-dialog').isVisible() && !(await discard.isVisible()), 'Escape must dismiss the confirmation and preserve edits');
        await page.keyboard.press('Escape');
        await discard.click();
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        await submitCli(page, 'SPLITPARTS');
        await page.locator('.split-text-item-unassigned', { hasText: 'ALLE KANTER AFGRATES' })
          .getByRole('button', { name: 'All', exact: true }).click();
        assert(await page.getByText(/Applied .* across all 2 parts/).isVisible(), 'Applying the note must explicitly confirm that both parts received it');
        const freeFields = await page.locator('.split-part-free-row textarea').evaluateAll((fields) => fields.map((field) => field.value));
        assert(freeFields.length === 2 && freeFields.every((value) => value.includes('ALLE KANTER AFGRATES')),
          'Both free fields must visibly contain the explicitly applied note');
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Discard & Close', exact: true }).click();
        return 'Title block on layer 0 ignored, explicit sheet note applied to both parts and Escape protects unsaved settings.';
      });

      await recordStep('Split Parts Studio', 'Open mixed-layer DXF → filter frame → preview cleanup', 'Protected mixed-layer title block and stacked heading', async () => {
        await openSheet('Mixed Layer Sheet.dxf', 'RAMME', { titleTextLayer: 'LABELS', interiorNote: true });
        await page.getByText(openedLine('Mixed Layer Sheet.dxf', 13, 3), { exact: true }).last().waitFor({ state: 'attached' });
        await submitCli(page, 'SPLITPARTS');
        await page.getByTestId('split-tab-rules').click();
        await page.locator('.split-layer-chip', { hasText: 'RAMME' }).click();
        await page.getByTestId('split-tab-parts').click();
        assert(/2 parts/.test(await page.getByTestId('split-part-count-pill').innerText()), 'Filtering RAMME must keep the title block out of the part count');
        await page.getByTestId('split-clean-active-btn').click();
        const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
        assert(changes.length === 3 && changes.some((row) => row.includes('DRILL THIS PART ONLY')), 'A note physically inside Part 101 must remain part-specific');
        assert(!changes.some((row) => /MATERIALE S235|Testfirma|Skala/.test(row)), 'Preview must exclude the stacked sheet heading and title texts after filtering');
        await capture('13-mixed-layer-cleanup');
        await page.getByTestId('split-confirm-clean-btn').click();
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        const savedTexts = (await getActiveDoc(page)).entities.filter((entity) => entity.type === 'text').map((entity) => entity.text);
        assert(savedTexts.length === 4 && savedTexts.some((value) => /Kunde: Testfirma/.test(value)) &&
          savedTexts.some((value) => /MATERIALE S235/.test(value)), 'Applying the preview must preserve the visible title texts and sheet material heading');
        return 'Part-specific drilling note matched; separate sheet heading and title block survived the frame filter.';
      });

      await recordStep('Split Parts Studio', 'Open single-part layer-0 sheet → Split Parts', 'Layer-0 frame around one part', async () => {
        await openSheet('Single Part Sheet.dxf', '0', { singlePart: true });
        await page.getByText(openedLine('Single Part Sheet.dxf', 10, 2), { exact: true }).last().waitFor({ state: 'attached' });
        await submitCli(page, 'SPLITPARTS');
        assert(/1 part$/.test(await page.getByTestId('split-part-count-pill').innerText()), 'The frame and title block must be excluded even with one cutting part');
        assert(await page.getByText('1/1 part selected', { exact: true }).isVisible(), 'The single-part footer must use the singular label');
        const row = await page.getByTestId('split-part-row-1').innerText();
        assert(row.includes('101_Bundplade_S355_2.5mm_1x.dxf') && !row.includes('BORES_M8'),
          'The filename must preserve the complete decimal thickness and keep the drilling instruction out');
        await capture('14-single-part-layer-zero');

        await page.getByTestId('split-tab-export').click();
        await page.getByLabel(/CSV Delimiter \(Excel\)/).selectOption(',');
        await page.getByTestId('split-tab-rules').click();
        await page.getByRole('button', { name: /Save as Customer Profile/ }).click();
        await page.getByTestId('split-profile-name-input').fill('Temporary Comma Profile');
        await page.locator('.split-inline-save').getByRole('button', { name: 'Save', exact: true }).click();
        await page.getByRole('button', { name: 'Delete Profile', exact: true }).click();
        await page.getByTestId('split-tab-export').click();
        assert(await page.getByLabel(/CSV Delimiter \(Excel\)/).inputValue() === ';', 'Deleting a custom profile must restore the built-in semicolon default');
        assert(await page.getByText('Unsaved profile changes', { exact: true }).count() === 0, 'Returning to factory defaults must clear the dirty indicator');
        await page.keyboard.press('Escape');
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        return 'One cutting plate, two ignored sheet contours, correct decimal thickness, a process note outside the filename and clean profile fallback.';
      });

      await recordStep('Split Parts Studio', 'Open title corner → export ZIP → clean', 'Real cutting lines and edge leader survive title separation', async () => {
        await openSheet('Open Title Corner.dxf', 'RAMME', { openTitle: true, titleTextLayer: 'LABELS' });
        await page.getByText(openedLine('Open Title Corner.dxf', 15, 3), { exact: true }).last().waitFor({ state: 'attached' });
        for (const input of ['LEADER', '300,30', '322,42', '', 'NOTE: DEBURR THIS EDGE']) await submitCli(page, input);
        await submitCli(page, 'SPLITPARTS');
        assert(await page.getByTestId('split-part-count-pill').innerText() === '2 parts', 'A frame-layer part remains eligible and the open title corner is excluded');
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('split-export-zip-btn').click(),
        ]);
        const zip = parseZipBuffer(fs.readFileSync(await download.path()));
        assert([...zip.keys()].filter((name) => name.endsWith('.dxf')).length === 2, 'The ZIP must contain two cutting files and no open title divider');
        const file = zip.get('102_AISI_304_3mm_2x.dxf');
        assert(file, 'Title fields must not overwrite Part 102 material, thickness or quantity');
        const exported = inspectExportedDxf(file.toString('utf8'));
        assert(exported.entityCounts.LINE === 1 && exported.entityCounts.LWPOLYLINE === 2,
          'The exported DXF must retain the actual plate, work line and rectangular cutout near the edge');
        assert(exported.customProperties.PartInfo?.includes('NOTE: DEBURR THIS EDGE'), 'The exported DXF must retain the edge leader note in PartInfo');
        await page.getByTestId('split-clean-active-btn').click();
        const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
        assert(changes.length === 3 && changes.some((row) => row.includes('DEBURR THIS EDGE')), 'The cleanup preview must list only the two plate labels and the edge leader');
        assert(!changes.some((row) => /Materiale:|Tykkelse:|Antal:/.test(row)), 'The cleanup preview must preserve metadata in the open title corner');
        await capture('15-open-title-cleanup');
        await page.getByTestId('split-confirm-clean-btn').click();
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        return 'Downloaded two correct DXFs with the frame-layer work line and snapped leader note. Cleanup excluded all title metadata.';
      });

      await recordStep('Split Parts Studio', 'Open layer-0 sheets with hidden RAMME title box → export and clean', 'Off, frozen and filtered layers still identify the sheet', async () => {
        for (const frameState of ['off', 'frozen', 'filtered']) {
          const name = `Title Frame ${frameState}.dxf`;
          await openSheet(name, '0', { frameState, frameStateLayer: 'RAMME', titleLayer: 'RAMME', titleTextLayer: 'LABELS', minimalTitle: true });
          await page.getByText(openedLine(name, 12, 3), { exact: true }).last().waitFor({ state: 'attached' });
          await submitCli(page, 'SPLITPARTS');
          if (frameState === 'filtered') {
            await page.getByTestId('split-tab-rules').click();
            await page.locator('.split-layer-chip', { hasText: 'RAMME' }).click();
            await page.getByTestId('split-tab-parts').click();
          }
          const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('split-export-zip-btn').click(),
          ]);
          const zip = parseZipBuffer(fs.readFileSync(await download.path()));
          const cuts = [...zip.keys()].filter((name) => name.endsWith('.dxf'));
          assert(cuts.length === 2, `The visible layer-0 sheet must yield two cutting files with RAMME ${frameState}`);
          for (const name of cuts) {
            const exported = inspectExportedDxf(zip.get(name).toString('utf8'));
            assert(exported.entityCounts.LWPOLYLINE === 1, `No sheet or title contour may enter ${name}`);
          }
          await page.getByTestId('split-clean-active-btn').click();
          const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
          assert(changes.length === 2 && changes.every((row) => /LABELS.*Pos/.test(row)), `Only the part labels may be cleaned with RAMME ${frameState}: ${changes.join(', ')}`);
          await capture(`16-title-frame-${frameState}`);
          await page.keyboard.press('Escape');
          await page.keyboard.press('Escape');
          if (frameState === 'filtered') await page.getByRole('button', { name: 'Discard & Close', exact: true }).click();
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        }
        return 'Two clean DXFs and only intended labels in the visible cleanup preview with the title layer off, frozen or filtered.';
      });

      await recordStep('Split Parts Studio', 'Open sheet with Part No. and a parts list → export ZIP', 'Keep the sheet numbering and table rows out of cutting files', async () => {
        await openSheet('Title and Parts List.dxf', 'RAMME', { partsList: true });
        await page.getByText(openedLine('Title and Parts List.dxf', 16, 3), { exact: true }).last().waitFor({ state: 'attached' });
        await submitCli(page, 'SPLITPARTS');
        assert(await page.getByRole('checkbox', { name: 'Ignore title block', exact: true }).isChecked() &&
          await page.getByRole('checkbox', { name: 'Ignore parts list', exact: true }).isChecked(),
        'Each automatically excluded outline must be identifiable in the preview');
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('split-export-zip-btn').click(),
        ]);
        const zip = parseZipBuffer(fs.readFileSync(await download.path()));
        assert([...zip.keys()].filter((name) => name.endsWith('.dxf')).length === 2 &&
          zip.has('101_Bundplade_S355_8mm_4x.dxf') && zip.has('102_AISI_304_3mm_2x.dxf'),
        'The title and parts list must not become separately exported contours');
        const bom = [...zip.entries()].find(([name]) => name.endsWith('parts_bom.csv'))?.[1].toString('utf8');
        assert(bom && !/4711|Pos 9|Betegnelse/.test(bom), 'Title numbering and table rows must not enter the BOM');
        await page.getByTestId('split-clean-active-btn').click();
        const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
        assert(changes.length === 2 && changes.every((row) => /LABELS.*Pos/.test(row) && !row.includes('Pos 9')),
          'The cleanup preview must preserve the title and parts list');
        await capture('17-title-parts-list');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        return 'Exactly two plate DXFs. Part number and parts list remain out of the BOM and cleanup preview.';
      });

      await recordStep('Split Parts Studio', 'Open RAMME sheet with small blanks and an edge note → export', 'A plain sheet border is not a cutting part', async () => {
        await openSheet('Small Blanks.dxf', 'RAMME', { smallBlanks: true });
        await page.getByText(openedLine('Small Blanks.dxf', 5, 3), { exact: true }).last().waitFor({ state: 'attached' });
        await submitCli(page, 'SPLITPARTS');
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('split-export-zip-btn').click(),
        ]);
        const zip = parseZipBuffer(fs.readFileSync(await download.path()));
        const cuts = [...zip.keys()].filter((name) => name.endsWith('.dxf')).sort();
        assert(cuts.join() === '1_Lasche_S235_3mm_2x.dxf,Part_02_1x.dxf', 'A note must not cause the sheet border to capture both blanks');
        for (const name of cuts) {
          const exported = inspectExportedDxf(zip.get(name).toString('utf8'));
          assert(exported.entityCounts.LWPOLYLINE === 1, `${name} must contain just its own blank contour`);
        }
        await page.getByTestId('split-clean-active-btn').click();
        const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
        assert(changes.length === 1 && !changes.some((row) => row.includes('laserskaeres')), 'The cleanup preview must leave the sheet note in the drawing');
        await capture('18-small-blanks-sheet-note');
        await page.getByTestId('split-confirm-clean-btn').click();
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        const remaining = (await getActiveDoc(page)).entities.filter((entity) => entity.type === 'text');
        assert(remaining.map(({ text }) => text).join() === 'Pos 1, 2 laserskaeres',
          'Confirming cleanup must leave the adjacent sheet note on the canvas');
        await capture('18-small-blanks-after-cleanup');
        return 'Each blank has one DXF with its own contour. The sheet note remains outside cleanup.';
      });

      await recordStep('Split Parts Studio', 'Export and clean drawings with different standalone parts lists',
        'The parts lists stay on the drawing and the cutting parts export', async () => {
        for (const [kind, entities, tableTexts, width, height] of [
          ['open', 8, 3, 100, 60], ['closed', 9, 3, 100, 60], ['columns', 25, 9, 100, 60],
          ['bottom', 22, 9, 100, 60], ['neighbor', 8, 3, 80, 50], ['filtered', 7, 3, 100, 60],
          ['offset', 8, 3, 100, 60], ['blank', 24, 8, 100, 60],
          ['template', 17, 4, 100, 60], ['tall', 14, 6, 100, 60], ['into-title', 17, 6, 100, 60],
          ['cells', 79, 9, 100, 60],
          ['tall-blank', 24, 8, 100, 60], ['tall-blank-cells', 78, 8, 100, 60],
          ['flush-offset', 8, 3, 100, 60], ['merged-cells', 76, 9, 100, 60],
          ['merged-polylines', 76, 9, 100, 60], ['merged-body', 77, 9, 100, 60],
          ['merged-body-with-cut', 81, 9, 100, 60], ['merged-body-with-extended-column', 77, 9, 100, 60],
        ]) {
          const file = `Standalone Parts List ${kind}.dxf`;
          await openSheet(file, 'RAMME', { detachedPartsList: kind, titleLayer: 'TITLE' });
          await page.getByText(openedLine(file, entities, 4), { exact: true })
            .last().waitFor({ state: 'attached' });
          await submitCli(page, 'SPLITPARTS');
          await page.getByTestId('split-tab-rules').click();
          if (kind === 'filtered') await page.locator('.split-layer-chip', { hasText: 'TITLE' }).click();
          else assert(await page.getByRole('checkbox', { name: 'Ignore parts list', exact: true }).isChecked(),
            'The standalone table must have its own checked ignore control');
          await capture(`27-${kind}-parts-list-rule`);
          await page.getByTestId('split-tab-parts').click();
          const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('split-export-zip-btn').click(),
          ]);
          const zip = parseZipBuffer(fs.readFileSync(await download.path()));
          const cuts = [...zip.keys()].filter((name) => name.endsWith('.dxf'));
          const isolatedCut = kind === 'merged-body-with-cut';
          const extendedColumn = kind === 'merged-body-with-extended-column';
          assert(cuts.join() === ['1_Plade_S235_5mm_2x.dxf', ...(isolatedCut || extendedColumn ? ['Part_02_1x.dxf'] : [])].join(),
            'The ZIP must contain exactly the expected cutting parts');
          const { entityCounts, lwVertices } = inspectExportedDxf(zip.get(cuts[0]).toString('utf8'));
          assert(Object.keys(entityCounts).filter((type) => type !== 'VIEWPORT').join() === 'LWPOLYLINE' &&
            entityCounts.LWPOLYLINE === 1 && lwVertices.length === 4 &&
            Math.max(...lwVertices.map(({ x }) => x)) === width && Math.max(...lwVertices.map(({ y }) => y)) === height,
          'The cut DXF must contain the plate contour alone');
          const bom = [...zip.entries()].find(([name]) => name.endsWith('parts_bom.csv'))?.[1].toString('utf8');
          assert(bom?.includes(`;S235;5mm;2;${width};${height};`) && !/Arkraekke|Betegnelse|S355|4711/.test(bom),
            'The BOM must contain the local material and quantity');
          if (isolatedCut || extendedColumn) {
            const cut = inspectExportedDxf(zip.get(cuts[1]).toString('utf8'));
            const dimensions = extendedColumn ? '0;5' : '20;14';
            assert(Object.keys(cut.entityCounts).filter((type) => type !== 'VIEWPORT').join() === 'LINE' &&
              cut.entityCounts.LINE === (extendedColumn ? 1 : 4) && bom.includes(`;Part_02;;;1;${dimensions};`),
              'The loose stroke or disconnected contour must export separately from the table grid');
          }
          await page.getByTestId('split-clean-active-btn').click();
          const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
          assert(changes.length === 1 && changes[0].includes('Pos 1 Plade'), 'The preview must list only the plate label');
          await capture(`27-${kind}-parts-list-cleanup`);
          await page.getByTestId('split-confirm-clean-btn').click();
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
          const remaining = (await getActiveDoc(page)).entities.filter((entity) => entity.type === 'text');
          assert(remaining.length === tableTexts && remaining.every(({ text }) => /Betegnelse|Arkraekke|Drawing No|Material:|Scale:/.test(text)),
            'All parts-list text must survive confirmed cleanup');
          await capture(`27-${kind}-parts-list-after-cleanup`);
        }
        return 'All parts lists and the filtered title block stay intact, with clean DXF and BOM downloads.';
      });

      await recordStep('Split Parts Studio', 'Open round blank inside two sheet margins → export ZIP', 'The DXF retains the round blank and excludes both sheet borders', async () => {
        await openSheet('Round Blank with Margins.dxf', '0', { roundBlankWithMargins: true, titleLayer: 'RAMME' });
        await page.getByText(openedLine('Round Blank with Margins.dxf', 4, 3), { exact: true }).last().waitFor({ state: 'attached' });
        await submitCli(page, 'SPLITPARTS');
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('split-export-zip-btn').click(),
        ]);
        const zip = parseZipBuffer(fs.readFileSync(await download.path()));
        const cuts = [...zip.keys()].filter((name) => name.endsWith('.dxf'));
        assert(cuts.join() === '1_Skive_S235_5mm_4x.dxf', 'Only the named round blank should be in the archive');
        const { entityCounts, circles } = inspectExportedDxf(zip.get(cuts[0]).toString('utf8'));
        assert(entityCounts.LWPOLYLINE === undefined && circles.length === 1 && circles[0].r === 25,
          'The DXF must contain the 50 mm round blank without an inner or outer sheet polyline');
        const bom = [...zip.entries()].find(([name]) => name.endsWith('parts_bom.csv'))?.[1].toString('utf8');
        assert(bom?.includes(';S235;5mm;4;50;50;'), 'The BOM dimensions must be those of the blank');
        assert(await page.getByText(/^Exported 1 part to /).isVisible(), 'The ZIP success notice must use the singular for one part');
        await capture('19-round-blank-double-border');
        await page.keyboard.press('Escape');
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        return 'The downloaded DXF contains only the 50 mm blank and the BOM dimensions agree.';
      });

      await recordStep('Split Parts Studio', 'Open standalone plate with interior label → export ZIP', 'An interior part label retains the standalone outer contour', async () => {
        await openSheet('Standalone Plate.dxf', 'RAMME', { standalonePlate: true });
        await page.getByText(openedLine('Standalone Plate.dxf', 4, 3), { exact: true }).last().waitFor({ state: 'attached' });
        await submitCli(page, 'SPLITPARTS');
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('split-export-zip-btn').click(),
        ]);
        const zip = parseZipBuffer(fs.readFileSync(await download.path()));
        const cuts = [...zip.keys()].filter((name) => name.endsWith('.dxf'));
        assert(cuts.join() === '7_Plade_S235_5mm_2x.dxf', 'The plate must remain one part with the interior position label');
        const { entityCounts } = inspectExportedDxf(zip.get(cuts[0]).toString('utf8'));
        assert(entityCounts.LWPOLYLINE === 2 && entityCounts.LINE === 1,
          'The exported DXF must contain its outer contour, cutout and marking');
        const bom = [...zip.entries()].find(([name]) => name.endsWith('parts_bom.csv'))?.[1].toString('utf8');
        assert(bom?.includes(';S235;5mm;2;100;60;'), 'The BOM dimensions must be those of the standalone plate');
        await capture('20-standalone-interior-label');
        await page.keyboard.press('Escape');
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        return 'The downloaded plate DXF contains both contours and the marking. Its label supplied the BOM values.';
      });

      await recordStep('Split Parts Studio', 'Open inset frame with labelled round blank → export ZIP', 'A custom frame stays out of the round blank DXF', async () => {
        await openSheet('Inset Frame.dxf', 'RAMME', { roundBlankCustom: true });
        await page.getByText(openedLine('Inset Frame.dxf', 4, 3), { exact: true }).last().waitFor({ state: 'attached' });
        await submitCli(page, 'SPLITPARTS');
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('split-export-zip-btn').click(),
        ]);
        const zip = parseZipBuffer(fs.readFileSync(await download.path()));
        const cuts = [...zip.keys()].filter((name) => name.endsWith('.dxf'));
        assert(cuts.join() === '1_Skive_S235_5mm_2x.dxf', 'The archive should contain only the labelled round blank');
        const { entityCounts, circles } = inspectExportedDxf(zip.get(cuts[0]).toString('utf8'));
        assert(entityCounts.LWPOLYLINE === undefined && circles.length === 1 && circles[0].r === 12,
          'The output must omit the 390 × 277 mm frame and retain the Ø24 blank on the same layer');
        const bom = [...zip.entries()].find(([name]) => name.endsWith('parts_bom.csv'))?.[1].toString('utf8');
        assert(bom?.includes(';S235;5mm;2;24;24;') && !bom.includes('laserskaeres'), 'The BOM must use the blank dimensions and omit the sheet note');
        await page.getByTestId('split-clean-active-btn').click();
        const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
        assert(changes.length === 1 && changes[0].includes('Pos 1 Skive'), 'Only the blank label may enter cleanup');
        await capture('21-inset-frame');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        return 'The ZIP contains a single Ø24 blank with matching BOM dimensions. The same-layer frame and the sheet note are excluded.';
      });

      await recordStep('Split Parts Studio', 'Open corner plate with a two-line part label → export ZIP', 'Stacked production data keeps the corner plate eligible', async () => {
        await openSheet('Corner Plate.dxf', 'RAMME', { stackedCorner: true });
        await page.getByText(openedLine('Corner Plate.dxf', 6, 3), { exact: true }).last().waitFor({ state: 'attached' });
        await submitCli(page, 'SPLITPARTS');
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('split-export-zip-btn').click(),
        ]);
        const zip = parseZipBuffer(fs.readFileSync(await download.path()));
        const cuts = [...zip.keys()].filter((name) => name.endsWith('.dxf'));
        assert(cuts.join() === '7_S235_5mm_2x.dxf', 'The plate name, material and quantity must come from the two labels');
        const { entityCounts } = inspectExportedDxf(zip.get(cuts[0]).toString('utf8'));
        assert(entityCounts.LWPOLYLINE === 2 && entityCounts.LINE === 1,
          'The corner plate must export with its cutout and marking');
        const bom = [...zip.entries()].find(([name]) => name.endsWith('parts_bom.csv'))?.[1].toString('utf8');
        assert(bom?.includes(';S235;5mm;2;100;60;'), 'The BOM must retain the stacked metadata and plate dimensions');
        await page.getByTestId('split-clean-active-btn').click();
        const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
        assert(changes.length === 2 && changes.some((row) => row.includes('Part No. 7')) &&
          changes.some((row) => row.includes('S235 5mm 2 stk')), 'The preview must list both lines of the part label');
        await capture('22-stacked-part-number');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        return 'The corner plate exports with its two contours, work line and production data from two separate labels.';
      });

      await recordStep('Split Parts Studio', 'Select A3 plate contours → clean → move → export again', 'Archived scoped metadata stays with the plate geometry', async () => {
        await openSheet('Paper Size Plate.dxf', 'RAMME', { standalonePlate: 'paper' });
        await page.getByText(openedLine('Paper Size Plate.dxf', 3, 3), { exact: true }).last().waitFor({ state: 'attached' });
        for (const input of ['LEADER', '0,30', '-18,30', '', 'Pos 7 Plade S235 5mm 2 stk']) await submitCli(page, input);
        for (const input of ['ZOOM', 'E']) await submitCli(page, input);
        await waitRaf(page);
        // The leader text runs across the top of the hole, so the hole is picked at its lowest point.
        for (const [index, [x, y]] of [[210, 297], [53, 16], [40, 46]].entries()) {
          const point = await worldToPagePoint(page, x, y);
          if (index > 0) await page.keyboard.down('Shift');
          await page.mouse.click(point.x, point.y);
          if (index > 0) await page.keyboard.up('Shift');
        }
        for (const stage of ['initial', 'cleaned', 'moved']) {
          if (stage === 'moved') {
            for (const input of ['SELECTALL', 'MOVE', '0,0', '50,50', 'ZOOM', 'E']) await submitCli(page, input);
            await page.keyboard.press('Escape');
            const hole = (await getActiveDoc(page)).entities.find((entity) => entity.type === 'circle');
            assert(hole?.center.x === 103 && hole.center.y === 76,
              'The plate and its hole must be translated 50 mm in both directions before re-export');
          }
          await submitCli(page, 'SPLITPARTS');
          if (stage === 'initial') assert(await page.getByRole('button', { name: 'Selection (3)', exact: true }).isVisible(),
            'The first cleanup must start with the three cutting elements selected');
          const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('split-export-zip-btn').click(),
          ]);
          const zip = parseZipBuffer(fs.readFileSync(await download.path()));
          const cuts = [...zip.keys()].filter((name) => name.endsWith('.dxf'));
          assert(cuts.join() === '7_Plade_S235_5mm_2x.dxf', 'The A3-sized plate must have the same filename after cleanup and movement');
          const { entityCounts, customProperties } = inspectExportedDxf(zip.get(cuts[0]).toString('utf8'));
          assert(entityCounts.LWPOLYLINE === 1 && entityCounts.CIRCLE === 1 && entityCounts.LINE === 1,
            'Both exports must retain the outer contour, hole and marking');
          assert(customProperties.PartInfo?.includes('Pos 7 Plade S235 5mm 2 stk'), 'The DXF must preserve the leader text as metadata');
          const bom = [...zip.entries()].find(([name]) => name.endsWith('parts_bom.csv'))?.[1].toString('utf8');
          assert(bom?.includes(';S235;5mm;2;420;297;'), 'Both BOMs must preserve the A3 plate dimensions');
          if (stage === 'initial') {
            await page.getByTestId('split-clean-active-btn').click();
            await page.getByTestId('split-confirm-clean-btn').click();
            await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
          } else {
            await capture(`23-paper-size-plate-${stage}`);
          }
          await page.keyboard.press('Escape');
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
          await page.keyboard.press('Escape');
        }
        return 'The re-exports retain the A3 plate, hole, line, filename and free-field text after cleanup and movement.';
      });

      await recordStep('Split Parts Studio', 'Filter a custom frame with a margin table → export and clean', 'Loose sheet rows stay outside the part BOM and cleanup', async () => {
        await openSheet('Loose Edge Rows.dxf', 'RAMME', { looseEdgeRows: true });
        await page.getByText(openedLine('Loose Edge Rows.dxf', 7, 3), { exact: true }).last().waitFor({ state: 'attached' });
        await submitCli(page, 'SPLITPARTS');
        await page.getByTestId('split-tab-rules').click();
        await page.locator('.split-layer-chip', { hasText: 'RAMME' }).click();
        await page.getByTestId('split-tab-parts').click();
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('split-export-zip-btn').click(),
        ]);
        const zip = parseZipBuffer(fs.readFileSync(await download.path()));
        const cuts = [...zip.keys()].filter((name) => name.endsWith('.dxf'));
        assert(cuts.join() === '1_Lasche_S235_5mm_2x.dxf', 'The exported part must use the local label instead of any margin row');
        const { entityCounts, customProperties } = inspectExportedDxf(zip.get(cuts[0]).toString('utf8'));
        assert(entityCounts.LWPOLYLINE === 1 && customProperties.PartInfo === 'Pos 1 Lasche S235 5mm 2 stk',
          'The DXF must contain one outline and only the local production data');
        const bom = [...zip.entries()].find(([name]) => name.endsWith('parts_bom.csv'))?.[1].toString('utf8');
        assert(bom?.includes(';S235;5mm;2;60;40;') && !/Sheet row|AB-4711|laserskaeres/.test(bom),
          'Sheet fields, range notes and table rows must stay out of the BOM');
        await page.getByTestId('split-clean-active-btn').click();
        const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
        assert(changes.length === 1 && changes[0].includes('Pos 1 Lasche'), 'The preview must list only the local label');
        await capture('24-margin-table-filtered');
        await page.getByTestId('split-confirm-clean-btn').click();
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        const remaining = (await getActiveDoc(page)).entities.filter((entity) => entity.type === 'text');
        assert(remaining.length === 4 && remaining.every(({ text }) => /Sheet row|AB-4711|laserskaeres/.test(text)),
          'Confirmed cleanup must leave all four sheet annotations on the drawing');
        return 'The filtered sheet retains its margin annotations and downloads clean local production data.';
      });

      await recordStep('Split Parts Studio', 'Export a sheet with manufacturing fields in its title block, then a sheet with a leader on its border',
        'Title and border annotations remain in the drawing', async () => {
        for (const [file, options, expected, protectedText] of [
          ['Title Manufacturing Fields.dxf', { productionTitle: true }, '1_Plade_S235_5mm_2x.dxf', /4711|Finish/],
          ['Leader on Sheet Border.dxf', { frameTip: true }, '1_Plade_S235_5mm_2x.dxf,Part_02_1x.dxf', /Pos 2/],
        ]) {
          await openSheet(file, 'RAMME', options);
          await page.getByText(openedLine(file, options.productionTitle ? 5 : 4, 3), { exact: true })
            .last().waitFor({ state: 'attached' });
          if (options.frameTip) {
            for (const input of ['LEADER', '0,100', '20,110', '', 'Pos 2 Skive S235 5mm 4 stk']) await submitCli(page, input);
          }
          await submitCli(page, 'SPLITPARTS');
          const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('split-export-zip-btn').click(),
          ]);
          const zip = parseZipBuffer(fs.readFileSync(await download.path()));
          const cuts = [...zip.keys()].filter((name) => name.endsWith('.dxf')).sort();
          assert(cuts.join() === expected, 'The ZIP must contain only cutting parts');
          const { entityCounts, lwVertices } = inspectExportedDxf(zip.get(cuts[0]).toString('utf8'));
          const figureTypes = Object.keys(entityCounts).filter((type) => type !== 'VIEWPORT');
          assert(entityCounts.LWPOLYLINE === 1 && figureTypes.length === 1 && lwVertices.length === 4 &&
            Math.max(...lwVertices.map(({ x }) => x)) === 100 && Math.max(...lwVertices.map(({ y }) => y)) === 60,
          `${file}: the plate DXF must contain the 100 × 60 mm cutting rectangle`);
          if (options.frameTip) {
            const { circles } = inspectExportedDxf(zip.get(cuts[1]).toString('utf8'));
            assert(circles.length === 1 && circles[0].r === 30, 'The round blank must produce its own cut');
          }
          const bom = [...zip.entries()].find(([name]) => name.endsWith('parts_bom.csv'))?.[1].toString('utf8');
          assert(bom?.includes(';S235;5mm;2;100;60;') && !protectedText.test(bom), 'The BOM must omit the sheet annotation');
          await page.getByTestId('split-clean-active-btn').click();
          const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
          assert(changes.length === 1 && changes[0].includes('Pos 1 Plade'), 'The preview must protect the title or border annotation');
          await capture(options.productionTitle ? '25-title-manufacturing-fields' : '26-leader-on-sheet-border');
          await page.getByTestId('split-confirm-clean-btn').click();
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
          assert((await getActiveDoc(page)).entities.some(({ text }) => protectedText.test(text ?? '')),
            'The annotation must remain on the drawing after confirmation');
        }
        return 'Manufacturing fields in the title and a leader on the border are preserved. Each cutting outline has its own DXF.';
      });

      await recordStep('Split Parts Studio', 'Export and clean plates next to margin rows', 'Only each plate caption reaches the DXF and BOM', async () => {
        for (const [kind, entities, name, size, sheetRows] of [
          ['table', 6, 'Lasche', [100, 60], ['Pos 1 Mounting plate', 'Pos 2 Support bracket', 'Pos 3 Gusset stiffener']],
          ['distant', 4, 'Plade', [180, 180], ['Pos 9 Sheet row']],
          ['corner', 3, 'Plade', [100, 60], []],
          ['below', 3, 'Lasche', [60, 60], []],
          ['right', 3, 'Plade', [100, 60], []],
          ['small', 5, 'Plade', [45, 30], ['Pos 1 Sheet row', 'Pos 2 Sheet row']],
          ['selected', 5, 'Beslag', [80, 20], ['Pos 2 Vinkel S235 5mm 4 stk']],
        ]) {
          const file = `Sheet Margin ${kind}.dxf`;
          await openSheet(file, 'RAMME', { marginRows: kind });
          await page.getByText(openedLine(file, entities, 3), { exact: true })
            .last().waitFor({ state: 'attached' });
          if (kind === 'selected') {
            await submitCli(page, 'ZOOM');
            await submitCli(page, 'E');
            const point = await worldToPagePoint(page, 85, 100);
            await page.mouse.click(point.x, point.y);
            await clickRibbonTab(page, 'Output');
            await clickRibbonTool(page, /^Split Parts$/i);
          } else await submitCli(page, 'SPLITPARTS');
          const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('split-export-zip-btn').click(),
          ]);
          const zip = parseZipBuffer(fs.readFileSync(await download.path()));
          const cuts = [...zip.keys()].filter((entry) => entry.endsWith('.dxf'));
          assert(cuts.join() === `1_${name}_S235_5mm_2x.dxf`, 'The part filename must use the local label and quantity');
          const drawing = inspectExportedDxf(zip.get(cuts[0]).toString('utf8'));
          const local = `Pos 1 ${name} S235 5mm 2 stk`;
          assert(drawing.entityCounts.LWPOLYLINE === 1 && drawing.customProperties.PartInfo === local &&
            Math.max(...drawing.lwVertices.map(({ x }) => x)) === size[0] &&
            Math.max(...drawing.lwVertices.map(({ y }) => y)) === size[1],
          'The DXF must contain the intended contour and only its own production text');
          const bom = [...zip.entries()].find(([entry]) => entry.endsWith('parts_bom.csv'))?.[1].toString('utf8');
          assert(bom?.includes(`;S235;5mm;2;${size[0]};${size[1]};`) &&
            sheetRows.every((row) => !bom.includes(row)), 'The BOM must omit all margin rows');
          await page.getByTestId('split-clean-active-btn').click();
          const changes = await page.getByTestId('split-clean-preview').locator('li').allTextContents();
          assert(changes.length === 1 && changes[0].includes(local), 'The preview must only list the part caption');
          await capture(`28-margin-${kind}-cleanup`);
          await page.getByTestId('split-confirm-clean-btn').click();
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
          const retained = (await getActiveDoc(page)).entities.filter(({ type }) => type === 'text').map(({ text }) => text);
          assert(retained.length === sheetRows.length && sheetRows.every((row) => retained.includes(row)),
            'The original margin rows must remain visible after cleanup');
          await capture(`28-margin-${kind}-after-cleanup`);
        }
        return 'Part files and BOM use the local label. All margin annotations survive confirmed cleanup.';
      });

      // Step: D2D-20261211-1741E0 — click a list row to zoom onto that part, step rows with the keyboard,
      // pan (middle mouse + background drag), wheel-zoom toward the cursor, then go back to all parts.
      await recordStep('Split Parts Studio', 'Click part row -> map zooms to part -> ↑/↓ -> pan -> wheel zoom -> All parts',
        'Selected row framed on the map with a way back', async () => {
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'Bar Stock.dxf', mimeType: 'application/dxf', buffer: barStockSheetDxf(),
        });
        await page.getByText(/^Opened "Bar Stock\.dxf"/).last().waitFor({ state: 'attached' });
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Split Parts$/i);
        await page.getByTestId('split-parts-dialog').waitFor();
        const countText = await page.getByTestId('split-part-count-pill').innerText();
        assert(/^7\s/.test(countText), `Expected 7 bar-stock parts, got "${countText}"`);
        const studio = await page.locator('.modal-split-parts').evaluate((card) => {
          const r = card.getBoundingClientRect();
          return { w: r.width, h: r.height, vw: window.innerWidth, vh: window.innerHeight, left: r.left, top: r.top,
            scrollW: document.documentElement.scrollWidth };
        });
        assert(studio.w >= studio.vw - 30 && studio.h >= studio.vh - 30 && studio.left >= 0 && studio.top >= 0 &&
          studio.scrollW <= studio.vw, `Split Parts must use the whole workspace without overflow: ${JSON.stringify(studio)}`);
        assert(await page.getByTestId('split-closeup-empty').isVisible(), 'The close-up must explain how to pick a part');

        const readView = () => page.locator('.split-map-svg').evaluate((svg) => {
          const [x, y, w, h] = svg.getAttribute('viewBox').split(/\s+/).map(Number);
          const r = svg.getBoundingClientRect();
          return { x, y, w, h, cx: x + w / 2, cy: y + h / 2, upp: w / r.width, left: r.left, top: r.top, pxW: r.width, pxH: r.height };
        });
        // Two frames for React, then let ResizeObserver-driven layout (close-up panel, splitter) settle too
        const settle = async () => { await waitRaf(page); await page.waitForTimeout(60); await waitRaf(page); await waitRaf(page); };
        const partBox = (row) => row.getAttribute('data-testid').then((id) => page
          .locator(`.split-svg-part[aria-label^="Part #${id.replace('split-part-row-', '')}:"] > rect`).first()
          .evaluate((rect) => {
            const n = (k) => Number(rect.getAttribute(k));
            const screen = rect.getBoundingClientRect();
            return { cx: n('x') + n('width') / 2, cy: n('y') + n('height') / 2, w: n('width'), h: n('height'),
              screenW: screen.width, screenH: screen.height, top: screen.top, bottom: screen.bottom };
          }));
        const near = (a, b, tol) => Math.abs(a - b) <= tol;
        const expectText = async (loc, re, msg) => {
          for (let i = 0; i < 40; i++) {
            if (re.test(await loc.innerText())) return;
            await page.waitForTimeout(25);
          }
          assert(false, `${msg} (saw "${await loc.innerText()}")`);
        };

        await settle();
        const overview = await readView();
        assert(overview.pxW > 0 && near(overview.w / overview.h, overview.pxW / overview.pxH, 0.01),
          `The map viewBox must match the canvas aspect ratio (whole canvas used, no letterboxing): ${JSON.stringify(overview)}`);
        const tinyRow = page.locator('.split-part-card', { hasText: '40.0×50.0' });
        const tinyBefore = await partBox(tinyRow);
        assert(tinyBefore.screenH < 30, `The tiny part should be hard to see in the overview (${tinyBefore.screenH}px)`);
        await capture('29-zoom-overview');

        // 1) Click the row (on its size badge, like a user scanning the list) -> the map frames that part
        await tinyRow.locator('.split-dim-badge').click();
        await settle();
        const zoomed = await readView();
        const tiny = await partBox(tinyRow);
        assert(zoomed.w < overview.w / 10, `Row click must zoom in strongly (viewBox ${overview.w.toFixed(0)} -> ${zoomed.w.toFixed(0)})`);
        // Framed: centred horizontally, vertically centred in the area below the "Viewing" chip
        const framedOk = async (view, box, label) => {
          const chipBottom = await page.getByTestId('split-map-focus-chip').evaluate((el) => el.getBoundingClientRect().bottom);
          assert(near(view.cx, box.cx, view.w * 0.02) && box.top >= chipBottom && box.bottom <= view.top + view.pxH &&
            near((box.top + box.bottom) / 2, (chipBottom + view.top + view.pxH) / 2, view.pxH * 0.08),
            `${label} must be framed below the chip (${JSON.stringify({ box, chipBottom, top: view.top, h: view.pxH })})`);
        };
        await framedOk(zoomed, tiny, 'The selected part');
        assert(tiny.screenH >= zoomed.pxH * 0.3 && tiny.screenH <= zoomed.pxH,
          `The selected part must fill a clear share of the map (${tiny.screenH.toFixed(0)} of ${zoomed.pxH.toFixed(0)}px)`);
        const chip = page.getByTestId('split-map-focus-chip');
        assert(await chip.isVisible() && /40\.0×50\.0/.test(await chip.innerText()), 'A visible chip must name the part being viewed');
        assert(await page.getByTestId('split-map-focus-halo').count() === 1, 'The selected part must get a highlight halo');
        assert(await page.locator('.split-svg-part.dimmed').count() === 6, 'The other parts must be dimmed');
        assert(await tinyRow.getAttribute('aria-current') === 'true', 'The clicked row must be marked as current');
        const closeUp = page.getByTestId('split-closeup');
        assert(await closeUp.isVisible() && /40\.0 × 50\.0/.test(await closeUp.innerText()) &&
          /Lasche/.test(await closeUp.innerText()) && await closeUp.locator('.split-closeup-line').count() >= 1,
          'The close-up must show the selected part outline, size and matched text');
        await capture('30-zoom-row-selected');

        // 2) Keyboard row navigation follows along on the map
        assert(await tinyRow.evaluate((row) => document.activeElement === row), 'The clicked row must take keyboard focus');
        const tinyId = await tinyRow.getAttribute('data-testid');
        await page.keyboard.press('ArrowDown');
        await settle();
        const nextId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        assert(nextId && nextId !== tinyId && nextId.startsWith('split-part-row-'), `ArrowDown must move focus to the next row (${nextId})`);
        const nextRow = page.getByTestId(nextId);
        const nextBox = await partBox(nextRow);
        const stepped = await readView();
        await framedOk(stepped, nextBox, 'ArrowDown: the next part');
        // A plain-click selection follows the arrow keys, so the row highlight, the chip and "Zoom to selected" agree
        const mergeBtn = page.getByTestId('split-merge-btn');
        const isSel = async (row) => /(^|\s)selected(\s|$)/.test((await row.getAttribute('class')) ?? '');
        assert(/\(1\)/.test(await mergeBtn.innerText()) && await isSel(nextRow) && !(await isSel(tinyRow)),
          'ArrowDown after a plain click must move the selection to the next row');
        // The first Space marks the row for merging; arrows then keep the selection and Space adds/removes rows
        await page.keyboard.press(' ');
        await settle();
        assert(/\(1\)/.test(await mergeBtn.innerText()) && await isSel(nextRow), 'The first Space must keep the focused row marked');
        await page.keyboard.press('ArrowUp');
        await settle();
        assert(await isSel(nextRow) && !(await isSel(tinyRow)), 'Arrow keys must keep a selection built with Space');
        await page.keyboard.press(' ');
        await expectText(mergeBtn, /\(2\)/, 'Space must add the focused row to the merge selection');
        await page.keyboard.press('ArrowDown');
        await settle();
        await page.keyboard.press(' ');
        await expectText(mergeBtn, /\(1\)/, 'Space again must remove a marked row');
        assert(await isSel(tinyRow) && !(await isSel(nextRow)), 'Only the row added with Space must stay selected');
        // Zoom to selected with the marked row elsewhere: map, chip and close-up all switch to the selected part
        await page.getByTestId('split-zoom-selected-btn').click();
        await settle();
        await expectText(chip, /Viewing/, 'Zoom to selected must make the chip say "Viewing"');
        assert(/40\.0 × 50\.0/.test(await closeUp.innerText()), 'Zoom to selected must show the selected part in the close-up');
        assert(near((await readView()).cx, tiny.cx, (await readView()).w * 0.02), 'Zoom to selected must frame the selected part');
        await nextRow.focus();
        // Two marked rows and the current row elsewhere: Zoom to selected frames both, and the close-up switches to one of them
        await page.keyboard.press(' ');
        await expectText(mergeBtn, /\(2\)/, 'Space must add the focused row to the merge selection');
        await page.keyboard.press('ArrowDown');
        await settle();
        await page.getByTestId('split-zoom-selected-btn').click();
        await settle();
        await expectText(chip, /Viewing 2 selected parts/, 'Zoom to selected must frame both marked parts');
        const idxOf = async (row) => (await row.getAttribute('data-testid')).replace('split-part-row-', '');
        const closeUpIdx = (await closeUp.locator('.split-closeup-title .split-map-focus-swatch').innerText()).trim();
        assert([await idxOf(tinyRow), await idxOf(nextRow)].includes(closeUpIdx),
          `The close-up must show one of the framed parts, not part #${closeUpIdx}`);
        await nextRow.focus();
        await page.keyboard.press(' ');
        await expectText(mergeBtn, /\(1\)/, 'Space must remove the row again');
        await page.keyboard.press('ArrowUp');
        await settle();
        assert(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')) === tinyId, 'ArrowUp must return to the previous row');
        let back = await readView();
        assert(near(back.cx, tiny.cx, back.w * 0.02), 'ArrowUp must frame the previous part again');
        const rowIds = await page.locator('.split-part-card').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')));
        await page.keyboard.press('End');
        await settle();
        assert(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')) === rowIds[rowIds.length - 1],
          'End must move to the last row');
        await framedOk(await readView(), await partBox(page.getByTestId(rowIds[rowIds.length - 1])), 'End: the last part');
        await page.keyboard.press('Home');
        await settle();
        assert(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')) === rowIds[0], 'Home must move to the first row');
        const firstBox = await partBox(page.getByTestId(rowIds[0]));
        await framedOk(await readView(), firstBox, 'Home: the first part');
        // Zoom out by hand: the chip switches to "Selected" with a way to frame it again; Enter re-frames it
        const homeView = await readView();
        await page.mouse.move(homeView.left + homeView.pxW / 2, homeView.top + homeView.pxH / 2);
        await page.mouse.wheel(0, 400);
        await settle();
        // The first row is not in the merge selection (kept with Space), so the chip calls it "Current"
        assert(/(Selected|Current) /.test(await page.getByTestId('split-map-focus-chip').innerText()) &&
          await page.getByTestId('split-zoom-focused-btn').isVisible(), 'After manual zoom the chip must name the part and offer Zoom to part');
        await page.getByTestId(rowIds[0]).focus();
        await page.keyboard.press('Enter');
        await settle();
        await framedOk(await readView(), firstBox, 'Enter: the focused part');
        // Back to the tiny part for the pan checks
        await tinyRow.locator('.split-dim-badge').click();
        await settle();
        back = await readView();
        assert(near(back.cx, tiny.cx, back.w * 0.02), 'Clicking the row again must frame it again');

        // 3) Middle-mouse drag pans the map by exactly the mouse distance
        const startX = back.left + back.pxW / 2;
        const startY = back.top + back.pxH / 2;
        await page.mouse.move(startX, startY);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(startX + 120, startY + 60, { steps: 6 });
        await page.mouse.up({ button: 'middle' });
        await settle();
        const panned = await readView();
        assert(near(panned.x, back.x - 120 * back.upp, back.upp * 2) && near(panned.y, back.y - 60 * back.upp, back.upp * 2) &&
          near(panned.w, back.w, back.w * 1e-6), 'Middle-drag must pan the map by the mouse distance without zooming');
        assert(/Selected/.test(await page.getByTestId('split-map-focus-chip').innerText()) &&
          await page.getByTestId('split-zoom-focused-btn').isVisible(), 'After panning away the chip must say "Selected", not "Viewing"');

        // 4) Left-drag on empty background pans too
        const bg = await page.locator('.split-map-svg').evaluate((svg) => {
          const r = svg.getBoundingClientRect();
          for (const fx of [0.08, 0.92, 0.5, 0.2, 0.8]) {
            for (const fy of [0.9, 0.1, 0.75, 0.3]) {
              const x = r.left + r.width * fx;
              const y = r.top + r.height * fy;
              if (document.elementFromPoint(x, y) === svg) return { x, y };
            }
          }
          return null;
        });
        assert(bg, 'Expected an empty background spot on the map');
        await page.mouse.move(bg.x, bg.y);
        await page.mouse.down();
        await page.mouse.move(bg.x - 80, bg.y - 40, { steps: 6 });
        await page.mouse.up();
        await settle();
        const dragged = await readView();
        assert(near(dragged.x, panned.x + 80 * panned.upp, panned.upp * 2) && near(dragged.y, panned.y + 40 * panned.upp, panned.upp * 2),
          'Background drag must pan the map');

        // 5) Wheel zoom keeps the point under the cursor fixed
        const cursorX = dragged.left + dragged.pxW * 0.3;
        const cursorY = dragged.top + dragged.pxH * 0.6;
        const worldX = dragged.x + (cursorX - dragged.left) * dragged.upp;
        const worldY = dragged.y + (cursorY - dragged.top) * dragged.upp;
        await page.mouse.move(cursorX, cursorY);
        await page.mouse.wheel(0, -240);
        await settle();
        const wheeled = await readView();
        assert(wheeled.w < dragged.w * 0.9, 'Wheel up must zoom in');
        assert(near(wheeled.x + (cursorX - wheeled.left) * wheeled.upp, worldX, wheeled.upp * 2) &&
          near(wheeled.y + (cursorY - wheeled.top) * wheeled.upp, worldY, wheeled.upp * 2), 'Wheel zoom must zoom toward the cursor');
        await capture('31-zoom-panned');

        // 6) One click back to the whole sheet
        await page.getByTestId('split-show-all-btn').click();
        await settle();
        const restored = await readView();
        assert(near(restored.x, overview.x, overview.upp) && near(restored.w, overview.w, overview.upp),
          'All parts must restore the overview');
        assert(!(await chip.isVisible()) && await page.locator('.split-svg-part.dimmed').count() === 0 &&
          await page.getByTestId('split-map-focus-halo').count() === 0, 'The focus highlight must clear on All parts');
        // Zooming by hand with no part in focus still offers the way back
        await page.mouse.move(restored.left + restored.pxW / 2, restored.top + restored.pxH / 2);
        await page.mouse.wheel(0, -240);
        await settle();
        await expectText(chip, /Zoomed in/, 'Manual zoom with no part in focus must show a "Zoomed in" chip');
        assert(/Zoomed in/.test(await page.getByTestId('split-map-status').textContent()), 'Screen readers must hear "Zoomed in"');
        await page.getByTestId('split-show-all-btn').click();
        await settle();
        assert(!(await chip.isVisible()), 'All parts must leave the zoomed-in state');

        // 7) Zoom to selected brings the still-selected part back; Fit all returns to the overview
        await page.getByTestId('split-zoom-selected-btn').click();
        await settle();
        const reselected = await readView();
        assert(reselected.w < overview.w / 10 && near(reselected.cx, tiny.cx, reselected.w * 0.02),
          'Zoom to selected must frame the selected part');
        await page.getByTestId('split-fit-all-btn').click();
        await settle();
        assert(near((await readView()).w, overview.w, overview.upp), 'Fit all must restore the overview');
        // Zoom to selected made that part the current one (Fit all keeps it); All parts clears it for the zoom-chip checks
        await expectText(chip, /Selected/, 'Zoom to selected must make the selected part the current one');
        await page.getByTestId('split-show-all-btn').click();
        await settle();
        // "+" then "−" lands back on the overview: no stale "Zoomed in" chip
        await page.getByTestId('split-zoom-in-btn').click();
        await settle();
        await expectText(chip, /Zoomed in/, '"+" from the overview must show the "Zoomed in" chip');
        await page.getByTestId('split-zoom-out-btn').click();
        await settle();
        assert(!(await chip.isVisible()) && near((await readView()).w, overview.w, overview.upp),
          'Zooming back out to the overview must clear the "Zoomed in" chip');
        // "−" from the overview zooms out past it: the chip must say so
        await page.getByTestId('split-zoom-out-btn').click();
        await settle();
        await expectText(chip, /Zoomed out/, '"−" from the overview must show a "Zoomed out" chip, not "Zoomed in"');
        await page.getByTestId('split-show-all-btn').click();
        await settle();
        // Panning at overview scale is neither zoomed in nor out
        const ov = await readView();
        await page.mouse.move(ov.left + ov.pxW / 2, ov.top + ov.pxH / 2);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(ov.left + ov.pxW / 2 + 60, ov.top + ov.pxH / 2 + 30, { steps: 4 });
        await page.mouse.up({ button: 'middle' });
        await settle();
        await expectText(chip, /Panned/, 'Panning from the overview must show a "Panned" chip, not "Zoomed in"');
        assert(/Panned/.test(await page.getByTestId('split-map-status').textContent()), 'Screen readers must hear "Panned"');
        await page.getByTestId('split-show-all-btn').click();
        await settle();

        // 7a) Ctrl-click a second row frames both; Ctrl-clicking one of them on the map un-frames the stale group
        // (page.mouse.click ignores a `modifiers` option, so map Ctrl-clicks hold Control on the keyboard)
        const flangeRowA = page.locator('.split-part-card', { hasText: '100.0×50.0' });
        await flangeRowA.locator('.split-part-filename').click({ modifiers: ['Control'] });
        await settle();
        await expectText(chip, /2 selected parts/, 'Ctrl-clicking a second row must frame both selected parts');
        const tinyIdx = (await tinyRow.getAttribute('data-testid')).replace('split-part-row-', '');
        const tinyHit = await page.locator(`.split-svg-part[aria-label^="Part #${tinyIdx}:"] > rect`).first().boundingBox();
        await page.keyboard.down('Control');
        await page.mouse.click(tinyHit.x + tinyHit.width / 2, tinyHit.y + tinyHit.height / 2);
        await page.keyboard.up('Control');
        await settle();
        await expectText(page.getByTestId('split-merge-btn'), /\(1\)/, 'Ctrl-click on the map must deselect the part');
        assert(!/2 selected parts/.test(await chip.innerText()), `The chip must not keep naming 2 parts after one is deselected ("${await chip.innerText()}")`);
        // Ctrl-clicking it on the map again (after the double-click interval): the chip names both selected parts
        await page.waitForTimeout(700);
        await page.keyboard.down('Control');
        await page.mouse.click(tinyHit.x + tinyHit.width / 2, tinyHit.y + tinyHit.height / 2);
        await page.keyboard.up('Control');
        await settle();
        await expectText(page.getByTestId('split-merge-btn'), /\(2\)/, 'Ctrl-click on the map must select the part again');
        await expectText(chip, /2 selected parts/, 'Ctrl-clicking a second part on the map must name both selected parts');
        await page.getByTestId('split-zoom-group-btn').click();
        await settle();
        await expectText(chip, /Viewing 2 selected parts/, 'Zoom to selected in the chip must frame both parts');

        // 7b) From a fresh overview (no part in focus), double-clicking a part on the map frames it on the first try
        if (await page.getByTestId('split-show-all-btn').isVisible()) {
          await page.getByTestId('split-show-all-btn').click();
          await settle();
        }
        assert(await page.getByTestId('split-closeup-empty').isVisible(), 'The overview must start without a part in the close-up');
        const flangeRow = page.locator('.split-part-card', { hasText: '100.0×50.0' });
        const flangeIdx = (await flangeRow.getAttribute('data-testid')).replace('split-part-row-', '');
        const flangeHit = await page.locator(`.split-svg-part[aria-label^="Part #${flangeIdx}:"] > rect`).first().boundingBox();
        await page.mouse.dblclick(flangeHit.x + flangeHit.width / 2, flangeHit.y + flangeHit.height / 2);
        await settle();
        assert(!(await page.locator('.split-reassign-banner').isVisible()), 'Double-clicking a part must not start text reassignment');
        await settle();
        const dbl = await readView();
        const flangeBox = await partBox(flangeRow);
        assert(dbl.w < overview.w / 5, `Double-click from the overview must zoom in on the first try (${overview.w.toFixed(0)} -> ${dbl.w.toFixed(0)})`);
        await framedOk(dbl, flangeBox, 'Double-click: the flange');

        // 8) The close-up shows holes: pick the flange with one bolt hole
        await flangeRow.locator('.split-part-filename').click();
        await settle();
        assert(await closeUp.locator('.split-closeup-line').count() >= 2 &&
          await page.getByTestId('split-closeup-holes').innerText() === '1' &&
          /1 hole\b/.test(await page.getByTestId('split-closeup-svg').getAttribute('aria-label')),
        'The close-up must draw the flange with its bolt hole and count the hole');
        await capture('32-closeup-hole');

        // The numbered swatch only toggles merge membership: the map and the "Viewing" chip stay on the flange
        const flangeView = await readView();
        const flangeChip = await chip.innerText();
        await page.locator('.split-part-card', { hasText: '40.0×50.0' }).locator('.split-swatch-btn').click();
        await settle();
        assert(await chip.innerText() === flangeChip && near((await readView()).cx, flangeView.cx, flangeView.upp),
          'The merge swatch must not change what the map shows');
        assert(/\(2\)/.test(await page.getByTestId('split-merge-btn').innerText()), 'The swatch must add the part to the merge selection');
        await page.locator('.split-part-card', { hasText: '40.0×50.0' }).locator('.split-swatch-btn').click();

        // 9) Drag the splitter: the map gets wider, the parts list keeps a usable width, the map re-fits
        const resizer = page.getByTestId('split-resizer');
        const before = await page.evaluate(() => ({
          map: document.querySelector('.split-map-pane').getBoundingClientRect().width,
          list: document.querySelector('.split-work-pane').getBoundingClientRect().width,
        }));
        const handle = await resizer.boundingBox();
        await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
        await page.mouse.down();
        await page.mouse.move(handle.x + handle.width / 2 + 150, handle.y + handle.height / 2, { steps: 8 });
        await page.mouse.up();
        await settle();
        const after = await page.evaluate(() => ({
          map: document.querySelector('.split-map-pane').getBoundingClientRect().width,
          list: document.querySelector('.split-work-pane').getBoundingClientRect().width,
        }));
        assert(after.map > before.map + 60 && after.list >= 399 && after.list < before.list,
          `Dragging the splitter must resize the panes (${JSON.stringify({ before, after })})`);
        const widened = await readView();
        assert(near(widened.w / widened.h, widened.pxW / widened.pxH, 0.01), 'The map must keep filling its canvas after a resize');
        await framedOk(widened, await partBox(flangeRow), 'After resizing the panes the flange');
        await resizer.focus();
        await page.keyboard.press('Home');
        const minMap = await page.evaluate(() => document.querySelector('.split-map-pane').getBoundingClientRect().width);
        assert(minMap >= 319 && minMap < after.map, 'Home on the splitter must shrink the map to its minimum');
        await settle();
        // Narrow map: the close-up keeps its height from empty to filled, so the first click never shifts the map
        await page.getByTestId('split-show-all-btn').click();
        await settle();
        const closeUpH = () => page.locator('.split-closeup').first().evaluate((el) => el.getBoundingClientRect().height);
        const emptyH = await closeUpH();
        await flangeRow.locator('.split-part-filename').click();
        await settle();
        const filledH = await closeUpH();
        assert(near(emptyH, filledH, 1), `Close-up height must not change on first focus in a narrow map (${emptyH} -> ${filledH})`);
        const clipped = await closeUp.evaluate((panel) => {
          const box = panel.getBoundingClientRect();
          return [...panel.querySelectorAll('.split-closeup-meta dd, .split-closeup-meta code, .split-closeup-title')]
            .filter((el) => el.getBoundingClientRect().right > box.right + 1).map((el) => el.textContent);
        });
        assert(clipped.length === 0, `The close-up must not clip details at the narrowest map width: ${clipped.join(', ')}`);
        const metaFit = await closeUp.evaluate((panel) => {
          const meta = panel.querySelector('.split-closeup-meta');
          return { metaBottom: meta.getBoundingClientRect().bottom, panelBottom: panel.getBoundingClientRect().bottom };
        });
        assert(metaFit.metaBottom <= metaFit.panelBottom + 1,
          `The close-up details must scroll inside the panel instead of being cut off: ${JSON.stringify(metaFit)}`);
        await capture('33b-closeup-narrow');
        await resizer.dblclick();
        await settle();
        const reset = await page.evaluate(() => document.querySelector('.split-map-pane').getBoundingClientRect().width);
        assert(near(reset, before.map, 3), 'Double-clicking the splitter must restore the default split');
        await capture('33-closeup-layout');

        // 10) Esc leaves the name field and its close-up together, keeping the studio open.
        const flangeName = page.locator('.split-part-card', { hasText: '100.0×50.0' }).locator('.split-input-name');
        await flangeName.click();
        assert(await chip.isVisible() && await flangeName.evaluate((el) => document.activeElement === el),
          'The name field must have focus with the part in view before Escape');
        await page.keyboard.press('Escape');
        assert(await page.getByTestId('split-parts-dialog').isVisible() &&
          !(await flangeName.evaluate((el) => document.activeElement === el)) && !(await chip.isVisible()),
          'One Escape must leave the field and return to all parts without closing the studio');
        await settle();
        const escView = await readView();
        assert(near(escView.w, overview.w, overview.upp * 2) && near(escView.x, overview.x, overview.upp * 2),
          'Esc must return the map to the overview of all parts');

        // 11) Narrow window (stacked layout): the map keeps a usable height and still frames the clicked part
        const fullViewport = page.viewportSize();
        await page.setViewportSize({ width: 820, height: 1000 });
        await settle();
        await tinyRow.locator('.split-dim-badge').click();
        await settle();
        const narrow = await readView();
        assert(narrow.pxH >= 140 && narrow.pxW > 300, `The stacked map must stay usable (${narrow.pxW}x${narrow.pxH})`);
        const narrowTiny = await partBox(tinyRow);
        assert(narrowTiny.top >= narrow.top && narrowTiny.bottom <= narrow.top + narrow.pxH,
          'The clicked part must be visible in the stacked map');
        await capture('34-narrow-stacked');
        await page.setViewportSize(fullViewport);
        await settle();
        await page.keyboard.press('Escape');

        await page.keyboard.press('Escape');
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        return `Row click zoomed ${Math.round(overview.w / zoomed.w)}x onto the 40×50 part, ↑/↓ followed, pan/wheel exact, All parts restored`;
      });

      // Step: long cut list — End reaches the last row (scrolled into view and framed); Reset clears a framed group
      await recordStep('Split Parts Studio', 'Long list: End -> last row in view + framed; Ctrl group -> Reset clears it',
        'Keyboard navigation and Reset stay consistent on a 45-part sheet', async () => {
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'Plate Sheet 45.dxf', mimeType: 'application/dxf', buffer: longPlateSheetDxf(45),
        });
        await page.getByText(/^Opened "Plate Sheet 45\.dxf"/).last().waitFor({ state: 'attached' });
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Split Parts$/i);
        await page.getByTestId('split-parts-dialog').waitFor();
        assert(/^45\s/.test(await page.getByTestId('split-part-count-pill').innerText()), 'Expected 45 plates');
        const cards = page.locator('.split-part-card');
        await cards.first().locator('.split-dim-badge').click();
        await page.keyboard.press('End');
        await waitRaf(page);
        await page.waitForTimeout(450); // smooth scroll
        const end = await page.evaluate(() => {
          const row = document.activeElement;
          const list = document.querySelector('[data-testid="split-parts-list"]').getBoundingClientRect();
          const r = row.getBoundingClientRect();
          return { id: row.getAttribute('data-testid'), inView: r.top >= list.top - 1 && r.bottom <= list.bottom + 1,
            chip: document.querySelector('[data-testid="split-map-focus-chip"]')?.textContent ?? '' };
        });
        const lastId = await cards.last().getAttribute('data-testid');
        assert(end.id === lastId && end.inView, `End must move to the last row and scroll it into view (${JSON.stringify(end)})`);
        assert(/Viewing/.test(end.chip) && /245/.test(end.chip), `The map must frame the last part (${end.chip})`);

        // Ctrl-click a second row -> 2 parts framed; edit a name -> Reset clears selection and the framed group
        await cards.nth(43).locator('.split-dim-badge').click({ modifiers: ['Control'] });
        const chip = page.getByTestId('split-map-focus-chip');
        await chip.getByText(/2 selected parts/).waitFor();
        await cards.first().locator('.split-input-name').fill('Renamed plate');
        await page.getByRole('button', { name: /Reset/ }).click();
        await waitRaf(page);
        assert(/\(0\)/.test(await page.getByTestId('split-merge-btn').innerText()), 'Reset must clear the selection');
        assert(!(await chip.isVisible()) || !/2 selected parts/.test(await chip.innerText()),
          'Reset must not leave the chip naming 2 selected parts');
        // Merge two rows, then Unmerge: the status message must follow instead of still saying "Merged"
        const waitText = async (loc, re, msg) => {
          for (let i = 0; i < 80; i++) {
            if (await loc.count() > 0 && re.test(await loc.first().innerText())) return;
            await page.waitForTimeout(25);
          }
          assert(false, `${msg} (saw "${await loc.count() > 0 ? await loc.first().innerText() : ''}")`);
        };
        await cards.nth(1).locator('.split-dim-badge').click();
        await cards.nth(2).locator('.split-dim-badge').click({ modifiers: ['Control'] });
        await waitText(page.getByTestId('split-merge-btn'), /\(2\)/, 'Ctrl-click must select two rows to merge');
        await page.getByTestId('split-merge-btn').click();
        const notice = page.locator('.split-notice');
        await waitText(notice, /Merged 2 parts/, 'Merge must report what it did');
        await page.getByRole('button', { name: 'Unmerge' }).click();
        await waitText(notice, /Unmerged: 2 parts/, 'Unmerge must replace the merge message');
        assert(/\(0\)/.test(await page.getByTestId('split-merge-btn').innerText()) && await cards.count() === 45,
          'Unmerge must restore the separate rows and clear the selection');
        await capture('35-long-list-end');
        await page.keyboard.press('Escape');
        if (await page.getByTestId('split-parts-dialog').isVisible()) await page.keyboard.press('Escape');
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        return `End reached ${lastId} on a 45-part list; Reset cleared the framed group`;
      });

      await recordStep('Split Parts Studio', 'Plate with a 0.2 mm corner gap: warning -> Show -> Close gap -> export -> Undo',
        'Open outlines are reported, never closed silently; one click closes them visibly and undoably', async () => {
        await page.getByTestId('file-open-input').setInputFiles({
          name: 'Gap Plate Sheet.dxf', mimeType: 'application/dxf', buffer: gapPlateSheetDxf(),
        });
        await page.getByText(/^Opened "Gap Plate Sheet\.dxf"/).last().waitFor({ state: 'attached' });
        const countLines = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'line').length;
        assert(await countLines() === 4, 'The drawing starts with the four outline LINEs');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Split Parts$/i);
        await page.getByTestId('split-parts-dialog').waitFor();
        const summary = page.getByTestId('split-open-outline-summary');
        await summary.waitFor();
        const summaryText = await summary.innerText();
        assert(/1 part has an open outline/.test(summaryText) && /1 hole inside is exported as a separate part\./.test(summaryText),
          `The top summary must name the open outline and the hole it splits off (${summaryText})`);
        assert(/^3\s/.test(await page.getByTestId('split-part-count-pill').innerText()),
          'Detection alone changes nothing: the open plate, its hole and the closed plate are still 3 parts');
        assert(await countLines() === 4, 'Detection must never add lines to the drawing');
        const warnings = page.locator('[data-testid^="split-gap-warning-"]');
        assert(await warnings.count() === 1, 'Exactly one part (the gapped plate) carries the warning; the closed plate none');
        const warningText = await warnings.first().innerText();
        assert(/Outline not closed \(gap 0\.20 mm\)/.test(warningText), `The part warning must give the gap width (${warningText})`);
        assert(await page.getByTestId('split-gap-marker').count() === 1, 'The map marks the one gap');

        // Show: the map zooms in on the gap and the close-up marks it
        await warnings.first().getByRole('button', { name: 'Show' }).click();
        await waitRaf(page);
        await page.getByTestId('split-closeup-gap-marker').first().waitFor();
        assert(/Outline not closed/.test(await page.getByTestId('split-closeup-outline').innerText()), 'The close-up names the open outline');
        await capture('36-gap-warning');

        // A name typed on the open plate must stay with the plate after closing (its part id changes)
        const openPlateName = page.locator('.split-part-card').filter({ has: warnings.first() }).locator('.split-input-name');
        await openPlateName.fill('Gap plate A');
        await openPlateName.press('Tab');
        // Close gap: one LINE across exactly the gap, the hole joins the plate, the warning goes away
        await warnings.first().getByRole('button', { name: 'Close gap' }).click();
        await page.getByTestId('split-gaps-closed-notice').waitFor();
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'split-gaps-undo-btn', null, { timeout: 3000 })
          .catch(() => assert(false, 'After Close gap the keyboard focus must move to the Undo button'));
        await page.waitForFunction(() => /^2\s/.test(document.querySelector('[data-testid="split-part-count-pill"]')?.textContent ?? ''));
        assert(!(await summary.isVisible()) && await warnings.count() === 0, 'After closing, no open outline is reported');
        const added = (await getActiveDoc(page)).entities.filter((e) => e.type === 'line');
        assert(added.length === 5 && added.some((e) => Math.abs(e.p1.x) < 1e-9 && Math.abs(e.p2.x) < 1e-9 &&
          Math.abs(Math.min(e.p1.y, e.p2.y)) < 1e-9 && Math.abs(Math.max(e.p1.y, e.p2.y) - 0.2) < 1e-9),
        'Exactly one straight LINE from (0, 0.2) to (0, 0) is added to the drawing');
        const plateCard = page.locator('.split-part-card').filter({ hasText: '200.0×100.0' });
        // The document commits first. The dialog restores edits in the outcome callback,
        // so the outline summary can already be visible while the input has a temporary name.
        const checkPlateName = async (message) => {
          await plateCard.locator('.split-input-name[value="Gap plate A"]').waitFor({ timeout: 3000 })
            .catch(() => assert(false, message));
          assert(await plateCard.locator('.split-input-name').inputValue() === 'Gap plate A', message);
        };
        assert(/· 1h/.test(await plateCard.locator('.split-dim-badge').innerText()), 'The plate now holds its hole');
        await checkPlateName('The typed part name stays with the closed plate');
        await capture('37-gap-closed');

        // The export holds the closing line and the hole in the plate's DXF
        await page.getByTestId('split-tab-export').click();
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 15000 }),
          page.getByTestId('split-export-zip-btn').click(),
        ]);
        const zip = parseZipBuffer(fs.readFileSync(await download.path()));
        const plates = [...zip.keys()].filter((name) => name.endsWith('.dxf'))
          .map((name) => inspectExportedDxf(zip.get(name).toString('utf8')));
        assert(plates.length === 2 && plates.some((d) => d.entityCounts.LINE === 5 && d.circles.length === 1),
          `The plate DXF must hold its 4 drawn lines, the closing line and the hole (${JSON.stringify(plates.map((d) => d.entityCounts))})`);
        await page.getByTestId('split-tab-parts').click();

        // Undo in the dialog takes the line out again and the warning returns
        await page.getByTestId('split-gaps-undo-btn').focus();
        await page.keyboard.press('Enter');
        await summary.waitFor();
        assert(await countLines() === 4, 'Undo must remove the closing line');
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'split-close-all-gaps-btn', null, { timeout: 3000 })
          .catch(() => assert(false, 'After Undo the keyboard focus must move to "Close all gaps"'));
        await checkPlateName('After Undo the name stays with the re-opened plate');
        // Renamed after a Close: the notice says before the click that Undo also reverts that, and Undo puts back
        // exactly the state from before the Close
        await page.getByTestId('split-close-all-gaps-btn').click();
        await page.getByTestId('split-gaps-closed-notice').waitFor();
        await page.waitForFunction(() => /^2\s/.test(document.querySelector('[data-testid="split-part-count-pill"]')?.textContent ?? ''));
        assert(!(await page.getByTestId('split-gaps-undo-reverts').isVisible()), 'Right after Close, Undo reverts nothing else');
        await plateCard.locator('.split-input-name').fill('Renamed after close');
        await plateCard.locator('.split-input-name').press('Tab');
        await page.getByTestId('split-gaps-undo-reverts').waitFor({ timeout: 3000 })
          .catch(() => assert(false, 'After a rename the notice must say that Undo also reverts it'));
        await page.getByTestId('split-gaps-undo-btn').click();
        await summary.waitFor();
        assert(await countLines() === 4, 'Undo must remove the closing line');
        await checkPlateName('Undo puts back the name from before the Close');
        // Detection changed after a Close: the notice warns, Undo puts the detection back and shows the re-opened plate
        await page.getByTestId('split-close-all-gaps-btn').click();
        await page.getByTestId('split-gaps-closed-notice').waitFor();
        await page.waitForFunction(() => /^2\s/.test(document.querySelector('[data-testid="split-part-count-pill"]')?.textContent ?? ''));
        await page.getByTestId('split-tab-rules').click();
        await page.getByTestId('split-detection-mode').selectOption('proximity-clusters');
        await page.getByTestId('split-tab-parts').click();
        await page.getByTestId('split-gaps-undo-reverts').waitFor({ timeout: 3000 })
          .catch(() => assert(false, 'After a detection change the notice must say that Undo also reverts it'));
        await page.getByTestId('split-gaps-undo-btn').click();
        await summary.waitFor();
        assert(await countLines() === 4, 'Undo must remove the closing line');
        await page.locator('.split-part-card.focused').filter({ hasText: '200.0×100.0' }).waitFor({ timeout: 3000 })
          .catch(() => assert(false, 'After Undo the re-opened plate must be the focused part'));
        await checkPlateName('The name is back on the re-opened plate');
        await page.getByTestId('split-tab-rules').click();
        assert(await page.getByTestId('split-detection-mode').inputValue() === 'contours-and-proximity', 'Undo puts the detection mode back');
        await page.getByTestId('split-tab-parts').click();
        // Close all, then leave the dialog: the app's Undo (Ctrl+Z) also removes it
        await page.getByTestId('split-close-all-gaps-btn').click();
        await page.getByTestId('split-gaps-closed-notice').waitFor();
        assert(await countLines() === 5, 'Close all gaps adds the closing line');
        // Saving the settings as a new profile preset is a new starting point: Undo is unavailable, looks disabled and
        // says why (Ctrl+Z still works); switching to another preset keeps it so
        await page.getByTestId('split-tab-rules').click();
        await page.getByRole('button', { name: 'Save as Customer Profile…', exact: true }).click();
        await page.getByTestId('split-profile-name-input').fill('Gap test preset');
        await page.getByTestId('split-profile-name-input').press('Enter');
        await page.getByTestId('split-tab-parts').click();
        await page.getByTestId('split-gaps-undo-unavailable').waitFor({ timeout: 3000 })
          .catch(() => assert(false, 'After saving a profile preset the notice must say that Undo is not available and why'));
        assert(await page.getByTestId('split-gaps-undo-btn').isDisabled(), 'After saving a profile preset the Undo button is disabled');
        assert(await page.getByTestId('split-gaps-undo-btn').evaluate((b) => getComputedStyle(b).cursor) === 'not-allowed',
          'The unavailable Undo button looks disabled');
        await page.getByTestId('split-profile-select').selectOption('builtin-proximity-open');
        await page.getByTestId('split-gaps-undo-unavailable').waitFor({ timeout: 3000 })
          .catch(() => assert(false, 'After a profile switch the notice must say that Undo is not available and why'));
        assert(await page.getByTestId('split-gaps-undo-btn').isDisabled(), 'After a profile switch the Undo button is disabled');
        const endedText = await page.getByTestId('split-gaps-closed-notice').innerText();
        assert(!/Undo takes out/.test(endedText) && (endedText.match(/Ctrl\+Z/g) ?? []).length === 1,
          `After a profile switch the notice never says what Undo would do, and names Ctrl+Z once (${endedText})`);
        assert(await countLines() === 5, 'A profile switch keeps the closing line');
        await page.keyboard.press('Escape');
        if (await page.getByTestId('split-parts-dialog').isVisible()) await page.keyboard.press('Escape');
        const discard = page.getByRole('button', { name: 'Discard & Close', exact: true });
        if (await discard.isVisible()) await discard.click();
        await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden' });
        await page.keyboard.press('Control+z');
        for (let i = 0; i < 40 && await countLines() !== 4; i++) await page.waitForTimeout(25);
        assert(await countLines() === 4, 'Ctrl+Z must undo the closing line');
        return 'The 0.2 mm gap was reported (summary, card, map, close-up), closed by one click into the export, and undone';
      });

      await recordStep('opdel-emner-ramme-03: Split Parts sorts out TITLE frame, empty title-block cells, loose DIM lines, and edge-to-edge BEND line with visible filtered-out notice',
        'Open customer sheet DXF (TITLE frame + 2-cell title block + DIM lines + BEND line across POS 1 + 3 parts with holes) -> run SPLITPARTS -> check 3 parts + filtered-out summary + Export ZIP',
        'Exactly 3 parts with holes intact, POS 1 not split in two, visible filtered-out summary naming frame/title/dimensions, and 3 DXFs in ZIP', async () => {
          const rect = (layer, x1, y1, x2, y2) => [
            0, 'LWPOLYLINE', 8, layer, 90, 4, 70, 1, 10, x1, 20, y1, 10, x2, 20, y1, 10, x2, 20, y2, 10, x1, 20, y2,
          ];
          const line = (layer, x1, y1, x2, y2) => [0, 'LINE', 8, layer, 10, x1, 20, y1, 11, x2, 21, y2];
          const circle = (layer, cx, cy, r) => [0, 'CIRCLE', 8, layer, 10, cx, 20, cy, 40, r];
          const txt = (layer, x, y, val) => [0, 'TEXT', 8, layer, 10, x, 20, y, 40, 5, 1, val];
          const shopDxf = [
            0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
            0, 'SECTION', 2, 'ENTITIES',
            // 600x400 sheet frame + 2-cell title block (left cell only "A3") on TITLE
            ...rect('TITLE', 0, 0, 600, 400),
            ...rect('TITLE', 420, 0, 600, 60),
            ...rect('TITLE', 420, 0, 490, 60),
            ...line('TITLE', 490, 30, 600, 30),
            ...txt('TITLE', 498, 40, 'Kunde: Nordisk Metal A/S'),
            ...txt('TITLE', 498, 12, 'Skala 1:1'),
            ...txt('TITLE', 430, 25, 'A3'),
            // POS 1: 120x80 made of 6 lines meeting edge-to-edge BEND line at x=100 + 1 hole
            ...line('0', 40, 240, 100, 240),
            ...line('0', 100, 240, 160, 240),
            ...line('0', 160, 240, 160, 320),
            ...line('0', 160, 320, 100, 320),
            ...line('0', 100, 320, 40, 320),
            ...line('0', 40, 320, 40, 240),
            ...line('BEND', 100, 240, 100, 320),
            ...circle('0', 70, 280, 8),
            ...txt('TEXT', 45, 224, 'POS 1 S235 3mm 4 stk'),
            // Loose dimension lines on DIM (previously became fake part 120_1x.dxf)
            ...line('DIM', 40, 324, 40, 342),
            ...line('DIM', 160, 324, 160, 342),
            ...line('DIM', 40, 336, 160, 336),
            ...txt('DIM', 92, 340, '120'),
            // POS 2 + POS 3 with holes
            ...rect('0', 220, 240, 320, 310),
            ...circle('0', 270, 275, 10),
            ...txt('TEXT', 225, 224, 'POS 2 S235 3mm 2 stk'),
            ...rect('0', 40, 80, 130, 140),
            ...circle('0', 85, 110, 6),
            ...txt('TEXT', 45, 64, 'POS 3 AISI304 2mm 6 stk'),
            0, 'ENDSEC', 0, 'EOF',
          ].join('\n');

          await page.getByTestId('file-open-input').setInputFiles({
            name: 'customer-shop-sheet.dxf',
            mimeType: 'application/dxf',
            buffer: Buffer.from(shopDxf, 'utf8'),
          });
          await page.waitForFunction(() => /customer-shop-sheet/i.test(document.querySelector('.doc-tab.active')?.textContent ?? ''), { timeout: 10000 });
          await ctx.submitCli(page, 'SPLITPARTS');
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'visible', timeout: 8000 });
          // Reset profile to Auto Smart (in case previous step switched preset)
          await page.getByTestId('split-profile-select').selectOption('builtin-smart-auto');
          await page.waitForFunction(() => /^3\s/.test(document.querySelector('[data-testid="split-part-count-pill"]')?.textContent ?? ''), { timeout: 5000 });

          const pill = await page.getByTestId('split-part-count-pill').innerText();
          assert(/^3\s/.test(pill), `Customer shop sheet must yield exactly 3 parts by default, got "${pill}"`);
          const filteredNotice = await page.getByTestId('split-filtered-summary').innerText();
          assert(/Sorted out/i.test(filteredNotice) && /dimension/i.test(filteredNotice) && /TITLE/i.test(filteredNotice) && /DIM/i.test(filteredNotice),
            `Split Parts must visibly report what was sorted out, got "${filteredNotice}"`);

          // Verify ZIP contains exactly 3 part DXF files (no frame, no title cell, no DIM part)
          await page.getByTestId('split-tab-export').click();
          const [dl] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('split-export-zip-btn').click(),
          ]);
          const zipEntries = parseZipBuffer(fs.readFileSync(await dl.path()));
          const dxfFiles = [...zipEntries.keys()].filter((k) => k.toLowerCase().endsWith('.dxf')).sort();
          assert(dxfFiles.length === 3, `ZIP must contain exactly 3 part DXFs, got ${JSON.stringify(dxfFiles)}`);
          assert(!dxfFiles.some((f) => /120_|Part_0[45]/i.test(f)), `No phantom DIM or title-cell DXFs allowed, got ${JSON.stringify(dxfFiles)}`);

          for (let tries = 0; tries < 3 && await page.getByTestId('split-parts-dialog').isVisible(); tries++) {
            await page.keyboard.press('Escape');
            const disc = page.getByRole('button', { name: 'Discard & Close', exact: true });
            if (await disc.isVisible().catch(() => false)) {
              await disc.click();
              break;
            }
            await page.waitForTimeout(100);
          }
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden', timeout: 4000 });
          return `3/3 parts (${dxfFiles.join(', ')}); notice="${filteredNotice}"`;
        });

      await recordStep('splitparts-ordreblad-01: Order sheet reads frame, 6 parts, 13-lang qty, sheet note, ambiguity prompt, totals & F1 Help',
        'Open 6-part order sheet (layer-0 border + holes + D-104 (2 st) + P-104 (2 pcs) + Orderblad note + ambiguous D-106 (2)) -> verify top held-out bar 1-click toggle, sheet defaults, ambiguity choice, live totals, inline edit, ZIP export, standalone plate with holes, and F1 Help with Preview off',
        '6 parts with holes intact, border held out + 1-click include/exclude at top, sheet material applied with per-part override winning, ambiguity resolved in 1 click, part+piece totals live before export, standalone plate kept intact, F1 finds Split Parts', async () => {
          const rect = (layer, x1, y1, x2, y2) => [
            0, 'LWPOLYLINE', 8, layer, 90, 4, 70, 1, 10, x1, 20, y1, 10, x2, 20, y1, 10, x2, 20, y2, 10, x1, 20, y2,
          ];
          const circle = (layer, cx, cy, r) => [0, 'CIRCLE', 8, layer, 10, cx, 20, cy, 40, r];
          const txt = (layer, x, y, val) => [0, 'TEXT', 8, layer, 10, x, 20, y, 40, 5, 1, val];

          const orderDxf = [
            0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
            0, 'SECTION', 2, 'ENTITIES',
            // 460x260 border frame on layer 0 + sheet-wide note
            ...rect('0', 0, 0, 460, 260),
            ...txt('0', 20, 242, 'Orderblad 4471 \u00B7 3 mm st\u00E5l'),
            // Row 1 (3 parts with holes)
            ...rect('0', 20, 145, 130, 220), ...circle('0', 55, 182, 8), ...circle('0', 100, 182, 8),
            ...txt('0', 25, 134, 'D-101 (2 st)'),
            ...rect('0', 175, 145, 285, 220), ...circle('0', 230, 182, 12),
            ...txt('0', 180, 134, 'D-102 (4 st) Alu 5mm'),
            ...rect('0', 330, 145, 440, 220), ...circle('0', 385, 182, 10),
            ...txt('0', 335, 134, 'D-103'),
            // Row 2 (3 parts with holes, including Swedish/English qty and ambiguous "D-106 (2)")
            ...rect('0', 20, 30, 130, 105), ...circle('0', 75, 67, 9),
            ...txt('0', 25, 18, 'D-104 (2 st)'),
            ...rect('0', 175, 30, 285, 105), ...circle('0', 205, 67, 6), ...circle('0', 255, 67, 6),
            ...txt('0', 180, 18, 'P-104 (2 pcs)'),
            ...rect('0', 330, 30, 440, 105), ...circle('0', 385, 67, 8),
            ...txt('0', 335, 18, 'D-106 (2)'),
            0, 'ENDSEC', 0, 'EOF',
          ].join('\n');

          await page.getByTestId('file-open-input').setInputFiles({
            name: 'ordreblad-4471.dxf',
            mimeType: 'application/dxf',
            buffer: Buffer.from(orderDxf, 'utf8'),
          });
          await page.waitForFunction(() => /ordreblad-4471/i.test(document.querySelector('.doc-tab.active')?.textContent ?? ''), { timeout: 10000 });
          await ctx.submitCli(page, 'SPLITPARTS');
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'visible', timeout: 8000 });
          await page.getByTestId('split-profile-select').selectOption('builtin-smart-auto');
          await page.waitForFunction(() => /^6\s/.test(document.querySelector('[data-testid="split-part-count-pill"]')?.textContent ?? ''), { timeout: 5000 });

          // 1) Top bar shows held-out border frame with 1-click include + restore
          const frameBar = page.getByTestId('split-excluded-frames-bar');
          assert(await frameBar.isVisible(), 'Top held-out frames bar must be visible');
          assert(/Held out:/i.test(await frameBar.innerText()) && /Border frame/i.test(await frameBar.innerText()),
            `Top bar must name held-out border frame: "${await frameBar.innerText()}"`);
          await page.getByTestId('split-include-frame-btn').first().click();
          await page.waitForFunction(() => !/^6\s/.test(document.querySelector('[data-testid="split-part-count-pill"]')?.textContent ?? ''), { timeout: 4000 });
          await page.getByTestId('split-exclude-frame-btn').first().click();
          await page.waitForFunction(() => /^6\s/.test(document.querySelector('[data-testid="split-part-count-pill"]')?.textContent ?? ''), { timeout: 4000 });

          // 2) Sheet note applied notice + per-part Alu 5mm wins over 3mm stål
          const sheetNotice = await page.getByTestId('split-sheet-defaults-notice').innerText();
          assert(/stål/i.test(sheetNotice) && /3mm/i.test(sheetNotice), `Sheet note notice missing material/thickness: "${sheetNotice}"`);
          const listText = await page.getByTestId('split-parts-list').innerText();
          assert(listText.includes('D-101_stål_3mm_2x.dxf') && listText.includes('D-102_Alu_5mm_4x.dxf') &&
            listText.includes('D-104_stål_3mm_2x.dxf') && listText.includes('P-104_stål_3mm_2x.dxf'),
            `Expected parsed names/qty/materials in list: ${listText.slice(0, 420)}`);

          // 3) Ambiguous "D-106 (2)" asks in UI; 1 click resolves to D-106 · 2x and updates total pieces 12 -> 13
          assert(/^12\s+pcs$/i.test((await page.getByTestId('split-piece-count-pill').innerText()).trim()),
            `Expected 12 pcs before resolving ambiguity, got "${await page.getByTestId('split-piece-count-pill').innerText()}"`);
          const ambRow = page.getByTestId('split-part-ambiguity-6');
          assert(await ambRow.isVisible(), 'Ambiguous text prompt must appear on part #6');
          await page.getByTestId('split-ambiguity-opt-6-0').click();
          await page.waitForFunction(() => /^13\s+pcs$/i.test((document.querySelector('[data-testid="split-footer-pieces"]')?.textContent ?? '').trim()), { timeout: 4000 });

          // 4) Edit quantity on Part #3 (D-103: 1 -> 5) and verify live piece total updates 13 -> 17
          const row3 = page.getByTestId('split-part-row-3');
          const qty3 = row3.locator('label.tiny input');
          await qty3.fill('5');
          await qty3.blur();
          await page.waitForFunction(() => /^17\s+pcs$/i.test((document.querySelector('[data-testid="split-footer-pieces"]')?.textContent ?? '').trim()), { timeout: 4000 });

          // Export ZIP -> 6 clean DXFs
          const [dl] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            page.getByTestId('split-export-zip-btn').click(),
          ]);
          const zipEntries = parseZipBuffer(fs.readFileSync(await dl.path()));
          const dxfFiles = [...zipEntries.keys()].filter((k) => k.toLowerCase().endsWith('.dxf')).sort();
          assert(dxfFiles.length === 6, `Order sheet ZIP must contain 6 DXFs, got ${JSON.stringify(dxfFiles)}`);

          for (let tries = 0; tries < 3 && await page.getByTestId('split-parts-dialog').isVisible(); tries++) {
            await page.keyboard.press('Escape');
            const disc = page.getByRole('button', { name: 'Discard & Close', exact: true });
            if (await disc.isVisible().catch(() => false)) {
              await disc.click();
              break;
            }
            await page.waitForTimeout(100);
          }
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden', timeout: 4000 });

          // 5) Standalone plate with holes + hole callouts is NEVER mistaken for a frame
          const plateDxf = [
            0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
            0, 'SECTION', 2, 'ENTITIES',
            ...rect('0', 0, 0, 240, 140),
            ...circle('0', 30, 30, 8), ...circle('0', 210, 30, 8),
            ...circle('0', 30, 110, 8), ...circle('0', 210, 110, 8),
            ...txt('0', 22, 16, '\u00D816'), ...txt('0', 202, 16, '\u00D816'),
            ...txt('0', 95, 65, 'D-104 (2 st)'),
            0, 'ENDSEC', 0, 'EOF',
          ].join('\n');
          await page.getByTestId('file-open-input').setInputFiles({
            name: 'standalone-plate.dxf',
            mimeType: 'application/dxf',
            buffer: Buffer.from(plateDxf, 'utf8'),
          });
          await page.waitForFunction(() => /standalone-plate/i.test(document.querySelector('.doc-tab.active')?.textContent ?? ''), { timeout: 10000 });
          await ctx.submitCli(page, 'SPLITPARTS');
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'visible', timeout: 8000 });
          assert(/^1\s+part$/i.test((await page.getByTestId('split-part-count-pill').innerText()).trim()),
            `Standalone plate must stay 1 part, got "${await page.getByTestId('split-part-count-pill').innerText()}"`);
          assert(/^2\s+pcs$/i.test((await page.getByTestId('split-piece-count-pill').innerText()).trim()),
            `Standalone plate must show 2 pcs, got "${await page.getByTestId('split-piece-count-pill').innerText()}"`);
          assert(await page.getByTestId('split-excluded-frames-bar').count() === 0, 'Standalone plate must not have a held-out frame');
          await page.keyboard.press('Escape');
          await page.getByTestId('split-parts-dialog').waitFor({ state: 'hidden', timeout: 4000 });

          return `Order sheet -> 6 parts / 17 pcs (${dxfFiles.length} DXFs), top frame toggle, sheet note + per-part win, ambiguity resolved, standalone plate kept as 1 part`;
        });

      assert(
        guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Page/console errors during Split Parts workflow: ${JSON.stringify(guards.telemetry)}`,
      );
      return { ok: true, steps: 27, commands: ['SPLITPARTS'] };
    } finally {
      await context.close();
    }
  },
};
