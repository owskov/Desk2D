#!/usr/bin/env node
/**
 * Deterministic Producer (Stage A of Producer -> Consumer Lab).
 *
 * Generates all 7 immutable frozen Test Packs (`fixture` + `sha256` + `manifest.json`)
 * plus the Producer-pinned lockfile (`packs.lock.json`) BEFORE any Consumer
 * (deterministic Playwright or `gpt-6-luna`) runs.
 * The Producer NEVER reads oracle verifier code or Consumer logs!
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const PACKS_DIR = path.join(__dirname, 'packs');
export const PACKS_LOCK_PATH = path.join(PACKS_DIR, 'packs.lock.json');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function readPacksLock() {
  if (!fs.existsSync(PACKS_LOCK_PATH)) {
    throw new Error(`Missing Producer lockfile: ${PACKS_LOCK_PATH}. Run node test-lab/fixtures/producer.mjs first.`);
  }
  return JSON.parse(fs.readFileSync(PACKS_LOCK_PATH, 'utf8'));
}

/**
 * Verify BOTH a Producer manifest's SHA-256 against `packs.lock.json` (preventing any Consumer
 * tamper of `oracle.postconditions`!) AND its fixture file SHA-256 BEFORE running any test!
 */
export function verifyPackFixtureHash(packDir, manifestFile = 'manifest.json', { verifyLock = true } = {}) {
  const manifestPath = path.join(packDir, manifestFile);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing Producer manifest: ${manifestPath}`);
  }
  const actualManifestSha = sha256File(manifestPath);
  const relManifestKey = `${path.basename(packDir)}/${manifestFile}`;
  if (verifyLock) {
    const lock = readPacksLock();
    const expectedManifestSha = lock?.manifests?.[relManifestKey];
    if (!expectedManifestSha) {
      throw new Error(`Producer lockfile ${PACKS_LOCK_PATH} has no pinned hash for "${relManifestKey}"`);
    }
    if (actualManifestSha !== expectedManifestSha) {
      throw new Error(
        `Producer manifest integrity mismatch for ${relManifestKey}: expected ${expectedManifestSha}, got ${actualManifestSha}`,
      );
    }
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.fixture?.file) {
    const absFixture = path.join(packDir, manifest.fixture.file);
    if (!fs.existsSync(absFixture)) {
      throw new Error(`Missing Producer fixture file: ${absFixture}`);
    }
    const actualSha = sha256File(absFixture);
    if (actualSha !== manifest.fixture.sha256) {
      throw new Error(
        `Producer fixture integrity mismatch for ${manifest.taskId}/${manifest.fixture.file}: expected ${manifest.fixture.sha256}, got ${actualSha}`,
      );
    }
    if (verifyLock) {
      const lock = readPacksLock();
      const relFixtureKey = `${path.basename(packDir)}/${manifest.fixture.file}`;
      if (lock?.fixtures?.[relFixtureKey] !== actualSha) {
        throw new Error(`Producer lockfile fixture hash mismatch for ${relFixtureKey}`);
      }
    }
    if (manifest.fixture.lispFile) {
      const lispSha = sha256File(path.join(packDir, manifest.fixture.lispFile));
      if (lispSha !== manifest.fixture.lispSha256) {
        throw new Error(`Producer fixture integrity mismatch for ${manifest.fixture.lispFile}`);
      }
    }
  }
  return manifest;
}

export function collectAllPackHashes() {
  const out = { packsLockSha256: fs.existsSync(PACKS_LOCK_PATH) ? sha256File(PACKS_LOCK_PATH) : null, manifests: {} };
  if (!fs.existsSync(PACKS_DIR)) return out;
  for (const entry of fs.readdirSync(PACKS_DIR, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const packDir = path.join(PACKS_DIR, entry.name);
    const manifestFiles = fs
      .readdirSync(packDir)
      .filter((f) => f === 'manifest.json' || /^manifest-.*\.json$/.test(f))
      .sort();
    for (const mf of manifestFiles) {
      const mPath = path.join(packDir, mf);
      const m = verifyPackFixtureHash(packDir, mf);
      out.manifests[`${entry.name}/${mf}`] = {
        manifestSha256: sha256File(mPath),
        fixtureSha256: m.fixture?.sha256 || null,
      };
    }
  }
  return out;
}

function makeBaseDoc(name, { units = 'mm', extraLayers = [], entities = [], blocks = {}, layouts = null } = {}) {
  const layers = [
    { name: '0', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    ...extraLayers,
  ];
  const withDefaults = (e) => ({ ltscale: 1, ...e });
  const normalizedBlocks = {};
  for (const [k, blk] of Object.entries(blocks)) {
    normalizedBlocks[k] = {
      ...blk,
      entities: (blk.entities || []).map(withDefaults),
    };
  }
  return {
    format: 'Free2dCad',
    schemaVersion: 3,
    document: {
      id: `producer_${name}`,
      name,
      createdAt: '2026-12-03T00:00:00.000Z',
      modifiedAt: '2026-12-03T00:00:00.000Z',
      currentLayer: '0',
      activeSpace: 'model',
      camera: { x: 250, y: 150, zoom: 1.5 },
      ucs: { origin: { x: 0, y: 0 }, rotation: 0 },
      tiledVports: 'single',
      settings: {
        units,
        precision: 2,
        gridVisible: true,
        gridSpacing: 10,
        snapEnabled: false,
        snapSpacing: 10,
        ortho: false,
        polar: false,
        polarAngleDeg: 45,
        osnapEnabled: true,
        otrack: true,
        dynInput: true,
        showLineweights: false,
        filletRadius: 10,
        chamferDist1: 10,
        chamferDist2: 10,
        osnapModes: {
          endpoint: true,
          midpoint: true,
          center: true,
          geometricCenter: true,
          quadrant: true,
          intersection: true,
          perpendicular: true,
          tangent: true,
          extension: false,
          parallel: false,
          insertion: true,
          node: true,
          nearest: false,
        },
      },
      layers,
      blocks: normalizedBlocks,
      dimStyles: [
        {
          name: 'Standard',
          textHeight: 3.5,
          arrowSize: 2.5,
          extOffset: 1.25,
          extExtend: 2.0,
          precision: 2,
          unitSuffix: '',
        },
      ],
      textStyles: [
        {
          name: 'Standard',
          fontFamily: 'sans-serif',
          height: 0,
          widthFactor: 1,
          obliqueDeg: 0,
          bold: false,
          italic: false,
        },
      ],
      currentTextStyle: 'Standard',
      layouts: layouts ?? [
        {
          id: 'layout_1',
          name: 'Layout1',
          paperSize: 'A3',
          orientation: 'landscape',
          viewports: [
            {
              id: 'vp_1',
              x: 20,
              y: 20,
              width: 380,
              height: 250,
              camera: { x: 250, y: 150, zoom: 1 },
              scale: 1,
              locked: false,
              frozenLayers: [],
            },
          ],
          paperEntities: [],
        },
      ],
      constraints: [],
      entities: entities.map(withDefaults),
    },
  };
}

/**
 * Adds 4 locked, non-plotting magenta (`#ff00ff`) cross-markers on layer `TEST_FIDUCIALS`.
 * Excluded from canonical diffs, extents, and box selections!
 */
export function buildFiducialLayerAndEntities(coords = [
  { x: 0, y: 0 },
  { x: 400, y: 0 },
  { x: 400, y: 250 },
  { x: 0, y: 250 },
], armHalf = 14) {
  const layer = {
    name: 'TEST_FIDUCIALS',
    color: '#ff00ff',
    linetype: 'CONTINUOUS',
    lineweight: 0.5,
    visible: true,
    frozen: false,
    locked: true,
    printable: false,
  };
  const entities = [];
  coords.forEach((pt, idx) => {
    entities.push({
      id: `fid_h_${idx}`,
      type: 'line',
      layer: 'TEST_FIDUCIALS',
      color: '#ff00ff',
      linetype: 'CONTINUOUS',
      lineweight: 0.5,
      ltscale: 1,
      p1: { x: pt.x - armHalf, y: pt.y },
      p2: { x: pt.x + armHalf, y: pt.y },
    });
    entities.push({
      id: `fid_v_${idx}`,
      type: 'line',
      layer: 'TEST_FIDUCIALS',
      color: '#ff00ff',
      linetype: 'CONTINUOUS',
      lineweight: 0.5,
      ltscale: 1,
      p1: { x: pt.x, y: pt.y - armHalf },
      p2: { x: pt.x, y: pt.y + armHalf },
    });
  });
  return { layer, entities, coords };
}

export function generateAllTestPacks() {
  fs.mkdirSync(PACKS_DIR, { recursive: true });
  const generated = [];

  // Pack 1: Golden Primitives + 100% Lossless AC1004 Fixture (LINE, CIRCLE, CCW+CW ARC, POLYLINE, POINT, TEXT — no blocks, no non-ACI colors, no MVIEW!)
  {
    const dir = path.join(PACKS_DIR, 'pack-01-golden-lossless');
    fs.mkdirSync(dir, { recursive: true });
    const losslessDoc = makeBaseDoc('LosslessAC1004', {
      layouts: [{ id: 'layout_empty', name: 'Layout1', paperSize: 'A4', orientation: 'landscape', viewports: [], paperEntities: [] }],
      entities: [
        { id: 'e_line1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: 0.25, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
        { id: 'e_line2', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: 0.25, p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } },
        { id: 'e_cir1', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: 0.25, center: { x: 50, y: 30 }, radius: 15 },
        { id: 'e_arc_ccw', type: 'arc', layer: '0', color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: 0.25, center: { x: 20, y: 30 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
        { id: 'e_arc_cw', type: 'arc', layer: '0', color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: 0.25, center: { x: 80, y: 30 }, radius: 8, startAngle: Math.PI, endAngle: Math.PI / 2, clockwise: true },
        {
          id: 'e_poly1',
          type: 'polyline',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'CONTINUOUS',
          lineweight: 0.25,
          closed: true,
          width: 0,
          vertices: [
            { x: 10, y: 5, bulge: 0 },
            { x: 35, y: 5, bulge: 0 },
            { x: 35, y: 15, bulge: 0 },
            { x: 10, y: 15, bulge: 0 },
          ],
        },
        {
          id: 'e_poly_bulge',
          type: 'polyline',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'CONTINUOUS',
          lineweight: 0.25,
          closed: false,
          width: 0,
          vertices: [
            { x: 10, y: 25, bulge: 0.5 },
            { x: 40, y: 25, bulge: 0 },
            { x: 40, y: 40, bulge: 0 },
          ],
        },
        { id: 'e_pt1', type: 'point', layer: '0', color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: 0.25, position: { x: 50, y: 5 } },
        { id: 'e_txt1', type: 'text', layer: '0', color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: 0.25, position: { x: 12, y: 50 }, text: 'AC1004_OK', height: 4, rotation: 0 },
        { id: 'e_txt_rot', type: 'text', layer: '0', color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: 0.25, position: { x: 60, y: 50 }, text: 'ROT30', height: 4, rotation: Math.PI / 6 },
      ],
    });
    const f2dPath = path.join(dir, 'lossless-ac1004.f2d');
    fs.writeFileSync(f2dPath, JSON.stringify(losslessDoc, null, 2) + '\n', 'utf8');
    const manifest = {
      taskId: 'pack-01-golden-lossless',
      fixture: { file: 'lossless-ac1004.f2d', sha256: sha256File(f2dPath) },
      preconditions: { space: 'model', vports: 1, dpr: 1, osnapModes: ['END', 'MID', 'CEN'] },
      intent: 'Open lossless-ac1004.f2d, draw a closing line from (100,60) to (0,60) and from (0,60) to (0,0), add a circle at (80,30) with radius 8, then verify geometry.',
      nativeDialogPolicy: { default: 'dismiss' },
      oracle: {
        postconditions: [
          { kind: 'entityCount', type: 'line', layer: '0', eq: 4 },
          { kind: 'entityCount', type: 'circle', layer: '0', eq: 2 },
          { kind: 'geom', select: { type: 'circle', layer: '0' }, predicate: 'radius', value: 8, tol: 1e-3 },
        ],
        exports: ['f2d', 'dwg'],
        consoleErrors: 0,
        cspViolations: 0,
      },
      budget: { maxActions: 30, maxImages: 6, maxTokens: 25000, maxWallSec: 180 },
      seed: 101,
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    generated.push(manifest.taskId);
  }

  // Pack 2: Architectural / Mechanical + Locked Fiducials + Locked Layer + Frozen Layer
  {
    const dir = path.join(PACKS_DIR, 'pack-02-arch-fiducials');
    fs.mkdirSync(dir, { recursive: true });
    // Place fiducials clear of (0,0) UCS X/Y axes arrows, wall_outer (50..350, 40..200), AND the top-left `VP1 · Model` pane badge!
    const fid = buildFiducialLayerAndEntities([
      { x: 160, y: -25 },
      { x: 410, y: -25 },
      { x: 410, y: 260 },
      { x: 15, y: 170 },
    ]);
    const archDoc = makeBaseDoc('ArchFloorPlan', {
      extraLayers: [
        { name: 'WALLS', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.35, visible: true, frozen: false, locked: false, printable: true },
        { name: 'LOCKED_GRID', color: '#94a3b8', linetype: 'DASHED', lineweight: 0.18, visible: true, frozen: false, locked: true, printable: true },
        { name: 'FROZEN_NOTES', color: '#f59e0b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: true, locked: false, printable: true },
        fid.layer,
      ],
      entities: [
        ...fid.entities,
        {
          id: 'wall_outer',
          type: 'polyline',
          layer: 'WALLS',
          color: 'BYLAYER',
          linetype: 'BYLAYER',
          lineweight: -1,
          closed: true,
          width: 0,
          vertices: [
            { x: 50, y: 40, bulge: 0 },
            { x: 350, y: 40, bulge: 0 },
            { x: 350, y: 200, bulge: 0 },
            { x: 50, y: 200, bulge: 0 },
          ],
        },
        { id: 'wall_corner_a', type: 'line', layer: 'WALLS', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, p1: { x: 100, y: 80 }, p2: { x: 200, y: 80 } },
        { id: 'wall_corner_b', type: 'line', layer: 'WALLS', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, p1: { x: 200, y: 80 }, p2: { x: 200, y: 160 } },
        { id: 'locked_axis', type: 'line', layer: 'LOCKED_GRID', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, p1: { x: 50, y: 120 }, p2: { x: 350, y: 120 } },
        { id: 'bolthole_1', type: 'circle', layer: 'WALLS', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, center: { x: 120, y: 140 }, radius: 12 },
      ],
    });
    const f2dPath = path.join(dir, 'arch-fiducials.f2d');
    fs.writeFileSync(f2dPath, JSON.stringify(archDoc, null, 2) + '\n', 'utf8');
    const manifest = {
      taskId: 'pack-02-arch-fiducials',
      fixture: { file: 'arch-fiducials.f2d', sha256: sha256File(f2dPath) },
      fiducialsWorld: fid.coords,
      preconditions: { space: 'model', vports: 1, dpr: 1.25, osnapModes: ['END', 'MID', 'CEN'] },
      intent: 'Add a new layer named DIMS, draw a circle at (280,120) with radius 20 on layer DIMS, and draw a line from non-snap interior point (135,62) to (245,175) on layer WALLS via fiducial-calibrated pointer clicks without deleting the locked axis on LOCKED_GRID.',
      nativeDialogPolicy: { default: 'dismiss' },
      oracle: {
        postconditions: [
          { kind: 'layerExists', name: 'DIMS', frozen: false, locked: false, visible: true },
          { kind: 'layerExists', name: 'FROZEN_NOTES', frozen: true },
          { kind: 'entityCount', type: 'line', layer: 'LOCKED_GRID', eq: 1 },
          { kind: 'entityCount', type: 'circle', layer: 'DIMS', eq: 1 },
          { kind: 'geom', select: { type: 'circle', layer: 'DIMS' }, predicate: 'radius', value: 20, tol: 1e-3, quantifier: 'all' },
          { kind: 'geom', select: { type: 'circle', layer: 'DIMS' }, predicate: 'center', value: { x: 280, y: 120 }, tol: 1e-2, quantifier: 'all' },
          { kind: 'geom', select: { type: 'line', layer: 'WALLS' }, predicate: 'endpoints', value: { p1: { x: 135, y: 62 }, p2: { x: 245, y: 175 } }, tol: 2.0 },
          { kind: 'geom', select: { type: 'polyline', layer: 'WALLS' }, predicate: 'area', value: 48000, tol: 1e-2, quantifier: 'all' },
        ],
        consoleErrors: 0,
        cspViolations: 0,
      },
      budget: { maxActions: 40, maxImages: 8, maxTokens: 30000, maxWallSec: 300 },
      seed: 202,
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    // Producer-owned Mode 2B manifest (External MCP Co-pilot on arch-fiducials.f2d) — Consumer NEVER defines its own oracle!
    const manifestMode2B = {
      taskId: 'pack-02-arch-fiducials-mode2b',
      mode: '2B_External_MCP_Copilot',
      fixture: { file: 'arch-fiducials.f2d', sha256: sha256File(f2dPath) },
      intent:
        'Read live browser selection via cad_get_ui_context, add layer MCP_PILOT (#00e5ff), and add a circle at (310,150) radius 15 plus a line from (100,80) to (310,150) on layer MCP_PILOT.',
      oracle: {
        postconditions: [
          { kind: 'layerExists', name: 'MCP_PILOT', frozen: false, locked: false, visible: true },
          { kind: 'layerExists', name: 'FROZEN_NOTES', frozen: true },
          { kind: 'entityCount', type: 'circle', layer: 'MCP_PILOT', eq: 1 },
          { kind: 'entityCount', type: 'line', layer: 'MCP_PILOT', eq: 1 },
          { kind: 'geom', select: { type: 'circle', layer: 'MCP_PILOT' }, predicate: 'radius', value: 15, tol: 1e-3, quantifier: 'all' },
          { kind: 'geom', select: { type: 'circle', layer: 'MCP_PILOT' }, predicate: 'center', value: { x: 310, y: 150 }, tol: 1e-2, quantifier: 'all' },
          { kind: 'geom', select: { type: 'line', layer: 'MCP_PILOT' }, predicate: 'endpoints', value: { p1: { x: 100, y: 80 }, p2: { x: 310, y: 150 } }, tol: 1e-2, quantifier: 'all' },
        ],
      },
      budget: { maxActions: 30, maxTokens: 25000, maxWallSec: 180 },
      seed: 203,
    };
    fs.writeFileSync(path.join(dir, 'manifest-mode2b.json'), JSON.stringify(manifestMode2B, null, 2) + '\n', 'utf8');
    generated.push(manifest.taskId);
  }

  // Pack 3: Interop & Adversarial (Danish Unicode æøå, 400m x 160m mm scale, DXF, duplicate-looking entities)
  {
    const dir = path.join(PACKS_DIR, 'pack-03-interop-adversarial');
    fs.mkdirSync(dir, { recursive: true });
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', 'VÆGGE_ÅØ', '10', '0', '20', '0', '11', '400000', '21', '0',
      '0', 'LINE', '8', 'VÆGGE_ÅØ', '10', '400000', '20', '0', '11', '400000', '21', '160000',
      '0', 'CIRCLE', '8', '0', '10', '200000', '20', '80000', '40', '25000',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    const dxfPath = path.join(dir, 'large-unicode.dxf');
    fs.writeFileSync(dxfPath, dxf, 'utf8');
    const manifest = {
      taskId: 'pack-03-interop-adversarial',
      fixture: { file: 'large-unicode.dxf', sha256: sha256File(dxfPath) },
      preconditions: { space: 'model', vports: 1, dpr: 1 },
      intent: 'Import large-unicode.dxf (400m x 160m with Danish layer VÆGGE_ÅØ), run Zoom Extents, run AUDIT, and verify circle radius 25000.',
      nativeDialogPolicy: { default: 'dismiss' },
      oracle: {
        postconditions: [
          { kind: 'entityCount', type: 'line', eq: 2 },
          { kind: 'entityCount', type: 'circle', eq: 1 },
          { kind: 'geom', select: { type: 'circle' }, predicate: 'radius', value: 25000, tol: 1e-2 },
        ],
        consoleErrors: 0,
        cspViolations: 0,
      },
      budget: { maxActions: 25, maxImages: 4, maxTokens: 20000, maxWallSec: 180 },
      seed: 303,
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    generated.push(manifest.taskId);
  }

  // Pack 4: Parametric & Scripting (.scr + .lsp)
  {
    const dir = path.join(PACKS_DIR, 'pack-04-scripting-parametric');
    fs.mkdirSync(dir, { recursive: true });
    const scrPath = path.join(dir, 'plate.scr');
    fs.writeFileSync(
      scrPath,
      [
        'RECTANG 0,0 200,100',
        'CIRCLE 30,30 10',
        'CIRCLE 170,30 10',
        'CIRCLE 170,70 10',
        'CIRCLE 30,70 10',
        '',
      ].join('\n'),
      'utf8',
    );
    const lspPath = path.join(dir, 'cross.lsp');
    fs.writeFileSync(
      lspPath,
      '(command "LINE" "0,50" "200,50" "")\n(command "LINE" "100,0" "100,100" "")\n',
      'utf8',
    );
    const manifest = {
      taskId: 'pack-04-scripting-parametric',
      fixture: { file: 'plate.scr', sha256: sha256File(scrPath), lispFile: 'cross.lsp', lispSha256: sha256File(lspPath) },
      preconditions: { space: 'model', vports: 1, dpr: 1 },
      intent: 'Run plate.scr and cross.lsp to produce a 200x100 plate with 4 R10 bolt holes and center cross lines.',
      nativeDialogPolicy: { default: 'dismiss' },
      oracle: {
        postconditions: [
          { kind: 'entityCount', type: 'circle', eq: 4 },
          { kind: 'entityCount', type: 'line', gte: 2 },
          { kind: 'geom', select: { type: 'circle' }, predicate: 'radius', value: 10, tol: 1e-3 },
        ],
        consoleErrors: 0,
        cspViolations: 0,
      },
      budget: { maxActions: 25, maxImages: 4, maxTokens: 20000, maxWallSec: 180 },
      seed: 404,
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    generated.push(manifest.taskId);
  }

  // Pack 5: Heavy Stress Pack (>4,000 top-level entities -> triggers IndexedDB heavy autosave + 100k+ expanded leaves via blocks!)
  {
    const dir = path.join(PACKS_DIR, 'pack-05-heavy-stress');
    fs.mkdirSync(dir, { recursive: true });
    // 1 block with 25 lines * 4,200 inserts = 105,000 expanded leaf entities AND 4,200 top-level entities (> 4,000 IDB threshold!)
    const blockEnts = [];
    for (let i = 0; i < 25; i++) {
      blockEnts.push({
        id: `b_l_${i}`,
        type: 'line',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        p1: { x: 0, y: i * 2 },
        p2: { x: 40, y: i * 2 },
      });
    }
    const heavyEntities = [];
    for (let row = 0; row < 60; row++) {
      for (let col = 0; col < 70; col++) {
        heavyEntities.push({
          id: `ins_${row}_${col}`,
          type: 'insert',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'CONTINUOUS',
          lineweight: -1,
          blockName: 'CELL_25',
          position: { x: col * 60, y: row * 60 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        });
      }
    }
    const heavyDoc = makeBaseDoc('HeavyStress105k', {
      blocks: {
        CELL_25: { name: 'CELL_25', basePoint: { x: 0, y: 0 }, entities: blockEnts },
      },
      entities: heavyEntities,
    });
    const f2dPath = path.join(dir, 'heavy-105k.f2d');
    fs.writeFileSync(f2dPath, JSON.stringify(heavyDoc), 'utf8');
    const manifest = {
      taskId: 'pack-05-heavy-stress',
      fixture: { file: 'heavy-105k.f2d', sha256: sha256File(f2dPath) },
      stats: { topLevelEntities: heavyEntities.length, expandedLeaves: heavyEntities.length * blockEnts.length },
      preconditions: { space: 'model', vports: 1, dpr: 1 },
      intent: 'Load heavy-105k.f2d (4,200 inserts / 105,000 expanded leaf entities), add one marker line, confirm IndexedDB heavy autosave completes without UI freeze.',
      nativeDialogPolicy: { default: 'dismiss' },
      oracle: {
        postconditions: [{ kind: 'entityCount', type: 'insert', eq: 4200 }],
        consoleErrors: 0,
        cspViolations: 0,
      },
      budget: { maxActions: 15, maxImages: 2, maxTokens: 15000, maxWallSec: 180 },
      seed: 505,
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    generated.push(manifest.taskId);
  }

  // Pack 6: Producer-owned Mode 2C Built-in AiAssistantPanel Mission (blank drawing -> 120x80 plate + R12 center hole)
  {
    const dir = path.join(PACKS_DIR, 'pack-06-luna-mode2c-plate');
    fs.mkdirSync(dir, { recursive: true });
    const manifest = {
      taskId: 'pack-06-luna-mode2c-plate',
      mode: '2C_BuiltIn_AiAssistantPanel',
      fixture: null,
      preconditions: { space: 'model', startBlank: true },
      intent: 'Create a rectangular plate 120x80 at origin with a center bolt hole radius 12.',
      expectedMinEntities: 2,
      oracle: {
        postconditions: [
          { kind: 'entityCount', type: 'polyline', eq: 1 },
          { kind: 'entityCount', type: 'circle', eq: 1 },
          { kind: 'geom', select: { type: 'polyline' }, predicate: 'area', value: 9600, tol: 0.05, quantifier: 'all' },
          { kind: 'geom', select: { type: 'polyline' }, predicate: 'bbox', value: { minX: 0, minY: 0, maxX: 120, maxY: 80 }, tol: 1e-2, quantifier: 'all' },
          { kind: 'geom', select: { type: 'circle' }, predicate: 'radius', value: 12, tol: 1e-3, quantifier: 'all' },
          { kind: 'geom', select: { type: 'circle' }, predicate: 'center', value: { x: 60, y: 40 }, tol: 1e-2, quantifier: 'all' },
        ],
        consoleErrors: 0,
        cspViolations: 0,
      },
      budget: { maxActions: 20, maxTokens: 20000, maxWallSec: 180 },
      seed: 606,
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    generated.push(manifest.taskId);
  }

  // Pack 7: Producer-pinned Bulged Polyline Explode Pack (shared by Suite 02 Tier 1 and M05_GEOM_BULGE_SIGN!)
  {
    const dir = path.join(PACKS_DIR, 'pack-07-bulge-explode');
    fs.mkdirSync(dir, { recursive: true });
    const bulgeDoc = makeBaseDoc('BulgeExplode', {
      entities: [
        {
          id: 'pl_bulge_1',
          type: 'polyline',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'CONTINUOUS',
          lineweight: 0.25,
          closed: false,
          width: 0,
          vertices: [
            { x: 0, y: 0, bulge: 0.5 },
            { x: 100, y: 0, bulge: 0 },
          ],
        },
      ],
    });
    const f2dPath = path.join(dir, 'bulge-explode.f2d');
    fs.writeFileSync(f2dPath, JSON.stringify(bulgeDoc, null, 2) + '\n', 'utf8');
    const manifest = {
      taskId: 'pack-07-bulge-explode',
      fixture: { file: 'bulge-explode.f2d', sha256: sha256File(f2dPath) },
      preconditions: { space: 'model', vports: 1, dpr: 1 },
      intent: 'Open bulge-explode.f2d, explode the single bulged polyline (bulge=+0.5 from (0,0) to (100,0)), and verify the resulting CCW arc center and orientation against independent first-principles bulge math.',
      nativeDialogPolicy: { default: 'dismiss' },
      oracle: {
        postconditions: [
          { kind: 'entityCount', type: 'arc', eq: 1 },
        ],
        consoleErrors: 0,
        cspViolations: 0,
      },
      budget: { maxActions: 10, maxImages: 1, maxTokens: 10000, maxWallSec: 60 },
      seed: 707,
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    generated.push(manifest.taskId);
  }

  // Write Producer-pinned lockfile `packs.lock.json` pinning SHA-256 of EVERY manifest (including oracle postconditions!) and fixture!
  const lockData = {
    version: 1,
    generatedBy: 'test-lab/fixtures/producer.mjs',
    manifests: {},
    fixtures: {},
  };
  for (const taskId of [...generated].sort()) {
    const packDir = path.join(PACKS_DIR, taskId);
    const manifestFiles = fs
      .readdirSync(packDir)
      .filter((f) => f === 'manifest.json' || /^manifest-.*\.json$/.test(f))
      .sort();
    for (const mf of manifestFiles) {
      const mPath = path.join(packDir, mf);
      lockData.manifests[`${taskId}/${mf}`] = sha256File(mPath);
      const m = JSON.parse(fs.readFileSync(mPath, 'utf8'));
      if (m.fixture?.file) {
        lockData.fixtures[`${taskId}/${m.fixture.file}`] = sha256File(path.join(packDir, m.fixture.file));
      }
      if (m.fixture?.lispFile) {
        lockData.fixtures[`${taskId}/${m.fixture.lispFile}`] = sha256File(path.join(packDir, m.fixture.lispFile));
      }
    }
  }
  fs.writeFileSync(PACKS_LOCK_PATH, JSON.stringify(lockData, null, 2) + '\n', 'utf8');

  // Self-validate EVERY generated .f2d pack against Desk2D's real CLI deserializer — fail loudly if dist-agent is missing!
  const cliBin = path.join(REPO_ROOT, 'dist-agent', 'free2dcad-cli.mjs');
  if (!fs.existsSync(cliBin)) {
    throw new Error(`Producer self-validation requires built dist-agent/free2dcad-cli.mjs at ${cliBin}. Run npm run build:agent first.`);
  }
  for (const taskId of generated) {
    const packDir = path.join(PACKS_DIR, taskId);
    const manifest = verifyPackFixtureHash(packDir, 'manifest.json');
    const fixtureFile = manifest?.fixture?.file;
    if (fixtureFile && fixtureFile.endsWith('.f2d')) {
      const res = spawnSync(
        process.execPath,
        [cliBin, 'inspect', fixtureFile, '--json', '--workspace', packDir],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      if (res.status !== 0) {
        throw new Error(`Producer self-validation FAILED for ${taskId}/${fixtureFile}: ${res.stderr || res.stdout}`);
      }
      const parsed = JSON.parse(res.stdout);
      if (parsed.ok === false || typeof parsed.entityCount !== 'number') {
        throw new Error(`Producer self-validation rejected ${taskId}/${fixtureFile}: ${res.stdout}`);
      }
    }
  }

  return generated;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const packs = generateAllTestPacks();
  console.log(`[producer] Generated ${packs.length} frozen test packs: ${packs.join(', ')}`);
}
