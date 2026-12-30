import { describe, expect, it, vi } from 'vitest';
import { CadDocument, CadEntity, computeDimensionGeometry, createBlankDocument, DimensionEntity } from '@core/index';
import { COMMAND_CATALOG } from '../core/commands';
import { calloutCount } from './autoDimension';
import { applyKerfToolpathPlan, planKerfToolpaths } from '../cam/camOps';
import { AgentSessionManager } from './sessionManager';
import { executeAgentTool } from './toolExecutor';
import { AgentDirectoryEntry, AgentHostIO, AgentToolResult } from './types';
import { autoDimensionDocument } from './autoDimension';
import { createMcpDispatcher, JsonRpcResponse } from './mcpProtocol';
import { type AgentActivity, AgentTabView, DesktopMcpStatus, startDesktopMcpHost } from './desktopMcpHost';
import { loadAppLanguage, type AppLanguage } from '../core/i18n';
import { agentDrawingTabName } from '../core/untitledDrawing';
import {
  AGENT_APPROVAL_CLIENTS,
  AGENT_CONNECTION_CHECK,
  agentExamples,
  AGENT_CONNECT_ERROR_CODES,
  AGENT_EXAMPLE_PROMPTS,
  AGENT_SETUP_GUIDE_URL,
  agentClientState,
  buildAgentCliCommand,
  buildAgentCodexToml,
  buildAgentCommandLine,
  buildAgentConnectPrompt,
  buildAgentLaunchArgs,
  buildAgentMcpJson,
  buildAgentSetupTexts,
  localizeAgentConnectError,
  describeAgentClientChoices,
  isSafeLaunchPath,
  launchChoicesFromClients,
  normalizeLaunchFolder,
  parseAgentClientStatuses,
  quoteLaunchArg,
} from './agentConnect';

/** An in-memory disk that behaves like the desktop app: existing files are only replaced with overwrite=true. */
function makeDisk(initial: Record<string, string> = {}) {
  const files = new Map<string, Uint8Array>();
  const enc = new TextEncoder();
  for (const [p, text] of Object.entries(initial)) files.set(p, enc.encode(text));
  const writes: Array<{ path: string; overwrite: boolean }> = [];
  const norm = (p: string) => p.replace(/\//g, '\\');
  const write = async (filePath: string, bytes: Uint8Array, overwrite: boolean) => {
    const p = norm(filePath);
    if (files.has(p) && !overwrite) {
      throw new Error(`"${p}" already exists. Pass overwrite=true to replace it, or write to a new name.`);
    }
    files.set(p, bytes);
    writes.push({ path: p, overwrite });
    return { resolvedPath: p, bytesWritten: bytes.length };
  };
  const io: AgentHostIO = {
    async readBinaryFile(filePath) {
      const bytes = files.get(norm(filePath));
      if (!bytes) throw new Error(`File not found: ${filePath}`);
      return { bytes, resolvedPath: norm(filePath) };
    },
    async readTextFile(filePath) {
      const bytes = files.get(norm(filePath));
      if (!bytes) throw new Error(`File not found: ${filePath}`);
      return { content: new TextDecoder().decode(bytes), resolvedPath: norm(filePath) };
    },
    writeTextFile: (filePath, content, options) => write(filePath, enc.encode(content), options?.overwrite === true),
    writeBinaryFile: (filePath, bytes, options) => write(filePath, bytes, options?.overwrite === true),
    async listDirectory(dirPath, options) {
      const dir = norm(dirPath).replace(/\\+$/, '');
      const entries: AgentDirectoryEntry[] = [];
      const seenDirs = new Set<string>();
      for (const [p, bytes] of files) {
        if (!p.startsWith(`${dir}\\`)) continue;
        const rest = p.slice(dir.length + 1).split('\\');
        if (rest.length === 1) {
          entries.push({ path: p, name: rest[0], isDir: false, size: bytes.length });
        } else {
          const sub = `${dir}\\${rest[0]}`;
          if (!seenDirs.has(sub)) {
            seenDirs.add(sub);
            entries.push({ path: sub, name: rest[0], isDir: true, size: 0 });
          }
          if (options.recursive) entries.push({ path: p, name: rest[rest.length - 1], isDir: false, size: bytes.length });
        }
      }
      return { path: dir, entries, truncated: false };
    },
  };
  return { io, files, writes, text: (p: string) => new TextDecoder().decode(files.get(p) ?? new Uint8Array()) };
}

/** A 200 x 100 plate with four ⌀10 holes and one ⌀20 hole, plus the clutter a workshop drawing carries. */
const PLATE_ENTITIES = [
  { type: 'rect', x: 0, y: 0, width: 200, height: 100, layer: 'PARTS' },
  { type: 'circle', center: { x: 20, y: 20 }, radius: 5, layer: 'PARTS' },
  { type: 'circle', center: { x: 180, y: 20 }, radius: 5, layer: 'PARTS' },
  { type: 'circle', center: { x: 20, y: 80 }, radius: 5, layer: 'PARTS' },
  { type: 'circle', center: { x: 180, y: 80 }, radius: 5, layer: 'PARTS' },
  { type: 'circle', center: { x: 100, y: 50 }, radius: 10, layer: 'PARTS' },
];
const CLUTTER_ENTITIES = [
  { type: 'text', position: { x: 100, y: 120 }, text: 'PLATE A - 3 mm S235', height: 8, layer: 'TEXT' },
  {
    type: 'dimension',
    dimType: 'linear',
    p1: { x: 0, y: 0 },
    p2: { x: 200, y: 0 },
    textPos: { x: 100, y: -25 },
    layer: 'DIMENSIONS',
  },
];

async function plateDxf(withClutter: boolean): Promise<string> {
  const mgr = new AgentSessionManager();
  await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Plate', units: 'mm' });
  const added = await executeAgentTool(mgr, 'cad_add_entities', {
    autoCreateLayers: true,
    entities: withClutter ? [...PLATE_ENTITIES, ...CLUTTER_ENTITIES] : PLATE_ENTITIES,
  });
  expect(added.ok, added.error).toBe(true);
  const exported = await executeAgentTool(mgr, 'cad_save_or_export', { format: 'dxf', returnInline: true });
  expect(exported.ok, exported.error).toBe(true);
  return String(exported.data?.content);
}

describe('Working drawing sheets',()=>{
  it('checks local examples and compares a revision without switching sessions or writing files', async()=>{
    const mgr=await plateSession(false);
    const before=mgr.getDocument();
    const disk=makeDisk({'example.dxf':await plateDxf(true)});
    const check=(args:object)=>executeAgentTool(mgr,'cad_check_drawing',args,disk.io);
    const result=await check({examples:['example.dxf'],previous:'example.dxf',standards:['ISO 1101']});
    expect(result).toMatchObject({ok:true,mutated:false,data:{revision:{removed:2},learned:{examples:1},framesChecked:0}});
    expect(result.data?.warnings).toContainEqual(expect.stringMatching(/No geometric tolerance/));
    expect((await check({examples:Array(11).fill('example.dxf')})).ok).toBe(false);
    expect((await check({previous:'other.txt'})).ok).toBe(false);
    expect((await check({previous:'missing.dxf'})).ok).toBe(false);
    expect(mgr.getDocument()).toBe(before);
    expect(disk.writes).toHaveLength(0);
    const plan=await executeAgentTool(mgr,'cad_create_working_drawing',{planOnly:true,datum:'upper right',language:'da',standards:['ISO 1101']});
    expect(plan).toMatchObject({ok:true,mutated:false,data:{tableRows:5,reference:{origin:{x:200,y:100}},review:{standards:['ISO 1101']}}});
  });
  it('previews without edits, applies once, and restores the model and layouts with one Undo',async()=>{
    const mgr=await plateSession(false);
    const source=mgr.getDocument();
    const sheet=(args:object)=>executeAgentTool(mgr,'cad_create_working_drawing',args);
    expect((await sheet({profile:'missing'})).ok).toBe(false);
    expect((await sheet({precision:20})).ok).toBe(false);
    const draft=await sheet({planOnly:true,holeTable:'always',paper:'A3'});
    expect(draft).toMatchObject({ok:true,mutated:false,data:{holes:5,tableRows:5,reviewRequired:true}});
    expect(mgr.getDocument()).toBe(source);
    const done=await sheet({holeTable:'always',paper:'A3'});
    expect(done).toMatchObject({ok:true,mutated:true,data:{...draft.data}});
    expect(mgr.getDocument().layouts[0].id).toBe(done.data?.layoutId);
    expect((await sheet({})).ok).toBe(false);
    await executeAgentTool(mgr,'cad_undo_redo',{action:'undo'});
    expect(mgr.getDocument().entities).toEqual(source.entities);
    expect(mgr.getDocument().layouts).toEqual(source.layouts);
  });
  it('reports per-file sheet quality, paired outputs, conflicts and failures without touching sources',async()=>{
    const source=await plateDxf(false);
    const disk=makeDisk({'parts\\plate.dxf':source,'parts\\empty.dxf':'0\nEOF\n'});
    const mgr=new AgentSessionManager();
    const run=(args:object={},extra:object={})=>executeAgentTool(mgr,'cad_batch',{
      files:['parts/plate.dxf','parts/empty.dxf'],steps:[{tool:'cad_create_working_drawing',arguments:args}],
      output:{dir:'out',format:'dxf',alsoPdf:true,...extra},
    },disk.io);
    expect((await run({planOnly:true})).ok).toBe(false);
    expect((await run({},{overwrite:true})).ok).toBe(false);
    const typo=await executeAgentTool(mgr,'cad_batch',{
      files:['parts/plate.dxf'],steps:[{tool:'cad_create_working_drawing',args:{language:'da'}}],
    },disk.io);
    expect(typo.ok).toBe(false);
    expect(typo.error).toContain('arguments');
    expect(disk.writes).toHaveLength(0);
    const batch=await run();
    expect(batch.data).toMatchObject({succeeded:1,failed:1,qualityReport:{sheetsCreated:1,visualReviewPending:1},
      results:[{ok:true,sheet:{holes:5,reviewRequired:true},pdf:expect.stringMatching(/plate\.pdf$/)},{ok:false}]});
    expect(disk.text('out\\plate.pdf')).toMatch(/^%PDF/);
    expect(disk.text('out\\plate.dxf')).toContain('VIEWPORT');
    expect((await run()).data).toMatchObject({failed:2,qualityReport:{sheetsCreated:0,visualReviewPending:0}});
    expect(disk.text('parts\\plate.dxf')).toBe(source);
    expect(disk.writes).toHaveLength(2);
  });
});

async function plateSession(withClutter: boolean): Promise<AgentSessionManager> {
  const mgr = new AgentSessionManager();
  await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Plate', units: 'mm' });
  const added = await executeAgentTool(mgr, 'cad_add_entities', {
    autoCreateLayers: true,
    entities: withClutter ? [...PLATE_ENTITIES, ...CLUTTER_ENTITIES] : PLATE_ENTITIES,
  });
  expect(added.ok, added.error).toBe(true);
  return mgr;
}

const dimsOf = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');

it('expands strokes to native geometry with one undo step and validates the whole batch before committing', async () => {
  const mgr = new AgentSessionManager();
  await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Strokes' });
  const draw = (paths: number[][]) => executeAgentTool(mgr, 'cad_add_entities', {
    autoCreateLayers: true, entities: [{ type: 'paths', layer: 'Outline', color: '#123456', paths }],
  });
  const line = [1, 2, 3, 4];
  for (const bad of [[line, [1, 2, 3]], [line, [0, 0, NaN, 1]], Array(501).fill(line)]) {
    expect((await draw(bad)).ok).toBe(false);
    expect(mgr.getDocument().entities).toHaveLength(0);
    expect(mgr.getDocument().layers.some(l => l.name === 'Outline')).toBe(false);
  }
  const result = await draw([line, [0, 1, 2, 3, 4, 5], [0, 0, 5, 0, 5, 4, 0, 0]]);
  expect(result.ok, result.error).toBe(true);
  const geometry = mgr.getDocument().entities;
  expect(geometry).toMatchObject([
    { type: 'line', p1: { x: 1, y: 2 }, p2: { x: 3, y: 4 } },
    { type: 'polyline', closed: false }, { type: 'polyline', closed: true },
  ]);
  expect(geometry.every(e => e.layer === 'Outline' && e.color.toLowerCase() === '#123456')).toBe(true);
  expect(new Set(geometry.map(e => e.id)).size).toBe(3);
  expect(mgr.getExistingSession('default')?.undoStack).toHaveLength(1);
});

it('keeps building width separate from stroke width so the windows stay visible', async () => {
  const mgr = new AgentSessionManager();
  await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Facades' });
  const result = await executeAgentTool(mgr, 'cad_add_entities', { entities: [
    { type: 'facades', heights: [15, 20], x: 25, width: 10, mirrorX: 0 },
  ] });
  expect(result.ok, result.error).toBe(true);
  const outlines = mgr.getDocument().entities.filter(e => e.type === 'polyline');
  expect(outlines).toHaveLength(4);
  for (const outline of outlines) {
    expect(outline.width ?? 0).toBe(0);
    expect(Math.abs(outline.vertices[1].x - outline.vertices[0].x)).toBeCloseTo(10);
  }
});

it('repeats and mirrors strokes locally, refusing oversized or invalid patterns atomically', async () => {
  const mgr = new AgentSessionManager();
  await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Symmetry' });
  const draw = (repeat: unknown) => executeAgentTool(mgr, 'cad_add_entities', {
    entities: [{ type: 'paths', paths: [[3, 0, 5, 1]], mirrorX: 2, repeat }],
  });
  for (const bad of [{ count: 251, dx: 1 }, { count: 3 }, { count: 1.5, dy: 2 }, { count: 2, dy: Infinity }]) {
    expect((await draw(bad)).ok).toBe(false);
    expect(mgr.getDocument().entities).toHaveLength(0);
  }
  expect((await draw({ count: 2, dy: 4 })).ok).toBe(true);
  expect(mgr.getDocument().entities).toMatchObject([
    { p1: { x: 3, y: 0 }, p2: { x: 5, y: 1 } }, { p1: { x: 1, y: 0 }, p2: { x: -1, y: 1 } },
    { p1: { x: 3, y: 4 }, p2: { x: 5, y: 5 } }, { p1: { x: 1, y: 4 }, p2: { x: -1, y: 5 } },
  ]);
});

it('accepts XY pairs for plate dimensions and rejects malformed points without adding partial dimensions', async () => {
  const mgr = new AgentSessionManager();
  await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Plate', units: 'mm' });
  const draw = (p1: unknown) => executeAgentTool(mgr, 'cad_add_entities', { entities: [
    { type: 'dimension', dimType: 'horizontal', p1: [0, 0], p2: { x: 70, y: 0 }, textPos: [35, -8] },
    { type: 'dimension', dimType: 'vertical', p1: [70, 0], p2: [70, 45] },
    { type: 'dimension', dimType: 'diameter', p1, p2: [39, 22.5], textPos: [50, 30] },
  ] });
  for (const bad of [undefined, [35], [35, 22, 0], ['35', 22], [NaN, 22], [35, Infinity], [35, 1e30]]) {
    const result = await draw(bad);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('entities[2].p1');
    expect(mgr.getDocument().entities).toHaveLength(0);
  }
  const result = await draw([35, 22.5]);
  expect(result.ok, result.error).toBe(true);
  expect(dimsOf(mgr.getDocument())).toMatchObject([
    { linearDir: 'horizontal', textPos: { x: 35, y: -8 } },
    { linearDir: 'vertical', p2: { x: 70, y: 45 } },
    { dimType: 'diameter', p1: { x: 35, y: 22.5 }, p2: { x: 39, y: 22.5 } },
  ]);
});

it('fits dimension text and arrows on a tiny new plate without altering the measured geometry or the drawing style', async () => {
  const mgr = new AgentSessionManager();
  await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Precision', units: 'mm' });
  const originalStyle = { ...mgr.getDocument().dimStyle };
  const dim = { type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 } };
  const result = await executeAgentTool(mgr, 'cad_add_entities', { entities: [
    { type: 'rect', x: 0, y: 0, width: 12.375, height: 7.5 },
    { ...dim, p2: { x: 12.375, y: 0 }, textPos: { x: 6, y: -3 } },
    { ...dim, p2: { x: 0, y: 7.5 }, textPos: { x: -3, y: 4 } },
  ] });
  expect(result.ok, result.error).toBe(true);
  const doc = mgr.getDocument();
  expect(doc.dimStyle).toEqual(originalStyle);
  const dims = dimsOf(doc);
  expect(dims.map(d => computeDimensionGeometry(d, doc).label)).toEqual(['12.38', '7.50']);
  expect(dims.every(d => d.dimScale! * doc.dimStyle.textHeight <= 0.75)).toBe(true);
});

it('sizes width and diameter annotations consistently when a demonstration draws the part first', async () => {
  const plate = [{ type: 'rect', x: -35, y: -22.5, width: 70, height: 45 },
    { type: 'circle', center: [0, 0], radius: 4 }];
  const dims = [
    { type: 'dimension', dimType: 'linear', p1: [-35, -22.5], p2: [35, -22.5], textPos: [0, -34] },
    { type: 'dimension', dimType: 'diameter', p1: [0, 0], p2: [4, 0], textPos: [15, 7] },
  ];
  const run = async (stages: object[][]) => {
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Plate', units: 'mm' });
    for (const entities of stages) {
      const result = await executeAgentTool(mgr, 'cad_add_entities', { entities });
      expect(result.ok, result.error).toBe(true);
    }
    const doc = mgr.getDocument();
    const annotations = dimsOf(doc);
    expect(annotations.map(d => computeDimensionGeometry(d, doc).value)).toEqual([70, 8]);
    return annotations.map(d => (d.dimScale ?? doc.dimStyle.scale) * doc.dimStyle.arrowSize);
  };
  const together = await run([[...plate, ...dims]]);
  expect(together[1]).toBeLessThan(4);
  expect(await run([plate, dims])).toEqual(together);
});

it('accepts horizontal and vertical dimension aliases in a mixed drawing batch without changing measurement axes', async () => {
  const mgr = new AgentSessionManager();
  await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Views', units: 'mm' });
  const dim = { type: 'dimension', p1: { x: 0, y: 0 }, p2: { x: 40, y: 20 } };
  const plate = { type: 'rect', x: 0, y: 0, width: 40, height: 20 };
  const add = (entities: object[]) => executeAgentTool(mgr, 'cad_add_entities', { entities });
  const result = await add([plate, { ...dim, dimType: 'horizontal' }, { ...dim, dimType: 'vertical' }]);
  expect(result.ok, result.error).toBe(true);
  const doc = mgr.getDocument();
  const dims = dimsOf(doc);
  expect(dims.map(d => d.dimType)).toEqual(['linear', 'linear']);
  expect(computeDimensionGeometry(dims[0], doc).value).toBeCloseTo(40, 9);
  expect(computeDimensionGeometry(dims[1], doc).value).toBeCloseTo(20, 9);
  expect(dims[0].textPos.y).toBeGreaterThan(20);
  expect(dims[1].textPos.x).toBeGreaterThan(40);
  expect((await add([plate, { ...dim, dimType: 'horizontal', linearDir: 'vertical' }])).ok).toBe(false);
  expect((await add([plate, { ...dim, dimType: 'banana' }])).ok).toBe(false);
  expect(mgr.getDocument().entities).toHaveLength(3);
});

describe('autoDimensionDocument — production dimensions without placing each one by hand', () => {
  it('adds overall size, grouped hole diameters and hole-position chains, and is idempotent', async () => {
    const mgr = await plateSession(false);
    const doc = mgr.getDocument();
    const res = autoDimensionDocument(doc);

    expect(res.overall).toEqual({ width: 200, height: 100 });
    expect(res.holeGroups).toEqual([
      { diameter: 10, count: 4 },
      { diameter: 20, count: 1 },
    ]);
    const dims = dimsOf(res.doc);
    expect(res.added).toBe(dims.length);
    expect(dims.every((d) => d.layer === 'DIMENSIONS')).toBe(true);
    expect(res.doc.layers.some((l) => l.name === 'DIMENSIONS')).toBe(true);
    // The geometry itself is untouched.
    expect(res.doc.entities.filter((e) => e.type !== 'dimension')).toEqual(doc.entities);

    // Overall width and height are measured over the full part.
    const linear = dims.filter((d) => d.dimType === 'linear');
    const spans = linear.map((d) => Number(Math.hypot(d.p2.x - d.p1.x, d.p2.y - d.p1.y).toFixed(6)));
    expect(spans).toContain(200);
    expect(spans).toContain(100);

    // One diameter per hole size; the count is in the text, the value stays live ("<>").
    const diameters = dims.filter((d) => d.dimType === 'diameter');
    expect(diameters).toHaveLength(2);
    expect(diameters.map((d) => d.textOverride).sort()).toEqual([undefined, '4x <>'].sort());

    // Hole positions: chains through the distinct centre coordinates (20, 100, 180 in X; 20, 50, 80 in Y).
    expect(linear.length).toBeGreaterThan(2);

    // A second run finds everything already there.
    const again = autoDimensionDocument(res.doc);
    expect(again.added).toBe(0);
    expect(again.skippedDuplicates).toBe(res.added);
    expect(again.doc).toBe(res.doc);
  });

  it('respects the switches, replaceExisting and an explicit text height', async () => {
    const mgr = await plateSession(true);
    const doc = mgr.getDocument();
    expect(dimsOf(doc)).toHaveLength(1);

    const overallOnly = autoDimensionDocument(doc, { holes: false, holePositions: false, textHeight: 7 });
    // The drawing already has the overall width: only the height is new.
    expect(overallOnly.added).toBe(1);
    expect(overallOnly.skippedDuplicates).toBe(1);
    expect(dimsOf(overallOnly.doc)).toHaveLength(2);
    expect(overallOnly.doc.dimStyle.textHeight).toBe(7);
    expect(overallOnly.doc.dimStyle.scale).toBe(1);
    // Without an explicit height the text is fitted to the part (200 mm part -> 5 mm text family).
    const fitted = autoDimensionDocument(doc, { holes: false, holePositions: false });
    const fittedHeight = fitted.doc.dimStyle.textHeight * fitted.doc.dimStyle.scale;
    expect(fittedHeight).toBeGreaterThanOrEqual(200 / 100);
    expect(fittedHeight).toBeLessThanOrEqual(200 / 25);

    const replaced = autoDimensionDocument(doc, { replaceExisting: true, holePositions: false });
    expect(replaced.removed).toBe(1);
    expect(dimsOf(replaced.doc)).toHaveLength(replaced.added);
    expect(replaced.added).toBe(4); // width, height, 4x ⌀10, ⌀20
  });

  it('lays the dimensions out readably: chains nearest the part, overall size outside, nothing on top of each other', async () => {
    const mgr = await plateSession(true); // has a part-name text above the plate and one old dimension below it
    const doc = mgr.getDocument();
    const res = autoDimensionDocument(doc, { replaceExisting: true });
    const style = res.doc.dimStyle;
    const h = style.textHeight * style.scale;
    const dims = dimsOf(res.doc);
    const horizontal = dims.filter((d) => d.dimType === 'linear' && d.linearDir === 'horizontal');
    const vertical = dims.filter((d) => d.dimType === 'linear' && d.linearDir === 'vertical');
    const span = (d: DimensionEntity) => Math.hypot(d.p2.x - d.p1.x, d.p2.y - d.p1.y);
    // A rendered digit is about 0.62 text heights wide.
    const textWidth = (d: DimensionEntity) => span(d).toFixed(style.precision).length * h * 0.62;
    expect(h).toBe(2.5); // the 2.5 mm ISO default already fits a 200 mm part without shrinking

    // The text height was fitted so every chain label fits inside its own segment.
    for (const d of [...horizontal, ...vertical]) expect(textWidth(d), `label of ${span(d)}`).toBeLessThanOrEqual(span(d));

    // Below the part: the chain row first, the overall width further out — never above, where the part name is.
    const chainY = horizontal.filter((d) => span(d) < 200).map((d) => d.textPos.y);
    const overallY = horizontal.find((d) => Math.abs(span(d) - 200) < 1e-6)!.textPos.y;
    expect(new Set(chainY).size).toBe(1);
    expect(chainY[0]).toBeLessThan(0);
    expect(overallY).toBeLessThan(chainY[0] - 2 * h);
    // Left of the part: same order.
    const chainX = vertical.filter((d) => span(d) < 100).map((d) => d.textPos.x);
    const overallX = vertical.find((d) => Math.abs(span(d) - 100) < 1e-6)!.textPos.x;
    expect(new Set(chainX).size).toBe(1);
    expect(overallX).toBeLessThan(chainX[0] - 2 * h);

    // Hole callouts sit up-right of their hole and keep clear of each other.
    const callouts = dims.filter((d) => d.dimType === 'diameter');
    expect(callouts).toHaveLength(2);
    for (const c of callouts) {
      expect(c.textPos.x).toBeGreaterThan(c.p1.x);
      expect(c.textPos.y).toBeGreaterThan(c.p1.y);
    }
    const [a, b] = callouts;
    expect(Math.abs(a.textPos.y - b.textPos.y) >= 3 * h || Math.abs(a.textPos.x - b.textPos.x) >= 9 * h).toBe(true);
  });

  it('staggers a tight chain on two rows and skips one that cannot be read', async () => {
    const holesAt = async (xsPos: number[], textHeight: number) => {
      const mgr = new AgentSessionManager();
      await executeAgentTool(mgr, 'cad_new_drawing', { units: 'mm' });
      const added = await executeAgentTool(mgr, 'cad_add_entities', {
        autoCreateLayers: true,
        entities: [
          { type: 'rect', x: 0, y: 0, width: 200, height: 100, layer: 'PARTS' },
          ...xsPos.map((x) => ({ type: 'circle', center: { x, y: 50 }, radius: 2, layer: 'PARTS' })),
        ],
      });
      expect(added.ok, added.error).toBe(true);
      return autoDimensionDocument(mgr.getDocument(), { textHeight });
    };
    const rowsOf = (res: ReturnType<typeof autoDimensionDocument>) =>
      new Set(
        dimsOf(res.doc)
          .filter((d) => d.dimType === 'linear' && d.linearDir === 'horizontal' && Math.hypot(d.p2.x - d.p1.x, d.p2.y - d.p1.y) < 200)
          .map((d) => Number(d.textPos.y.toFixed(6))),
      ).size;

    // 25 mm steps with 10 mm text ("25.00" is ~31 mm wide): two alternating rows.
    const staggered = await holesAt([25, 50, 75, 100, 125, 150, 175], 10);
    expect(rowsOf(staggered)).toBe(2);
    // The same holes with 5 mm text fit on one row.
    expect(rowsOf(await holesAt([25, 50, 75, 100, 125, 150, 175], 5))).toBe(1);
    // 6 mm steps with 10 mm text cannot be read on two rows either: no chain, and the reason is reported.
    const skipped = await holesAt([90, 96, 102, 108], 10);
    expect(rowsOf(skipped)).toBe(0);
    expect(skipped.notes.join(' ')).toMatch(/Skipped the X position chain/);
    expect(skipped.overall).toEqual({ width: 200, height: 100 });
  });

  it('explains itself on an empty drawing instead of failing silently', () => {
    const res = autoDimensionDocument(createBlankDocument('Empty', 'mm'));
    expect(res.added).toBe(0);
    expect(res.overall).toBeNull();
    expect(res.notes.join(' ')).toMatch(/No visible geometry/);
  });
});

describe('desktop agent tools', () => {
  it('cad_auto_dimension measures holes that lie inside blocks, and says what it could not measure', async () => {
    // A plate whose two holes were collected in a block, saved as DXF and opened again (how many workshop files look).
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Blocked', units: 'mm' });
    await executeAgentTool(mgr, 'cad_add_entities', {
      autoCreateLayers: true,
      entities: [
        { type: 'rect', x: 0, y: 0, width: 100, height: 50, layer: 'PARTS' },
        { type: 'circle', center: { x: 20, y: 25 }, radius: 5, layer: 'PARTS' },
        { type: 'circle', center: { x: 80, y: 25 }, radius: 5, layer: 'PARTS' },
      ],
    });
    const holeIds = mgr.getDocument().entities.filter((e) => e.type === 'circle').map((e) => e.id);
    const blocked = await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'create_block', blockName: 'HOLES', entityIds: holeIds, removeOriginals: true });
    expect(blocked.ok, blocked.error).toBe(true);
    expect(mgr.getDocument().entities.some((e) => e.type === 'circle')).toBe(false);
    const disk = makeDisk();
    expect((await executeAgentTool(mgr, 'cad_save_or_export', { format: 'dxf', path: 'C:\\Jobs\\blocked.dxf' }, disk.io)).ok).toBe(true);
    const reopened = new AgentSessionManager();
    expect((await executeAgentTool(reopened, 'cad_open', { path: 'C:\\Jobs\\blocked.dxf' }, disk.io)).ok).toBe(true);
    const res = await executeAgentTool(reopened, 'cad_auto_dimension', {});
    expect(res.ok, res.error).toBe(true);
    expect(res.data?.overall).toEqual({ width: 100, height: 50 });
    expect(res.data?.holeGroups).toEqual([{ diameter: 10, count: 2 }]);
    expect(res.summary).toMatch(/2x ⌀10/);
    expect(res.data?.warnings).toBeUndefined();
    // The block itself is untouched: still one reference, no loose circles.
    expect(reopened.getDocument().entities.filter((e) => e.type === 'insert')).toHaveLength(1);
    expect(reopened.getDocument().entities.some((e) => e.type === 'circle')).toBe(false);

    // A reference that is moved, turned and scaled: the holes are measured where they really are.
    const doc = mgr.getDocument();
    const withInsert = (change: Record<string, unknown>): CadDocument => ({
      ...doc,
      entities: doc.entities.map((e) => (e.type === 'insert' ? ({ ...e, ...change } as typeof e) : e)),
    });
    const turned = autoDimensionDocument(withInsert({ scaleX: 2, scaleY: 2, rotation: Math.PI / 2, position: { x: 300, y: 0 } }), { holePositions: false, overall: false });
    expect(turned.holeGroups).toEqual([{ diameter: 20, count: 2 }]);
    expect(turned.warnings).toEqual([]);
    const callout = dimsOf(turned.doc).find((d) => d.dimType === 'diameter')!;
    // Block point (80, 25) → scaled (160, 50) → turned a quarter (-50, 160) → moved to (250, 160).
    expect(callout.p1.x).toBeCloseTo(250, 6);
    expect(callout.p1.y).toBeCloseTo(160, 6);

    // Stretched to an oval, the holes have no diameter: that is said instead of leaving them out silently.
    const oval = autoDimensionDocument(withInsert({ scaleX: 2, scaleY: 1 }));
    expect(oval.holeGroups).toEqual([]);
    expect(oval.warnings).toEqual([
      'Block "HOLES": 2 circle(s) are stretched to ovals by unequal X/Y scale (of this block reference or of one inside it) and got no hole dimension.',
    ]);
    // The same when the unequal scale sits on a reference inside another block, whose own scale is equal.
    const nestedDoc: CadDocument = {
      ...doc,
      blocks: {
        ...doc.blocks,
        OUTER: { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: doc.entities.filter((e) => e.type === 'insert').map((e) => ({ ...e, id: 'inner-ref', scaleX: 2, scaleY: 1 })) },
      },
      entities: doc.entities.map((e) => (e.type === 'insert' ? ({ ...e, blockName: 'OUTER', scaleX: 3, scaleY: 3 } as typeof e) : e)),
    };
    const nested = autoDimensionDocument(nestedDoc);
    expect(nested.holeGroups).toEqual([]);
    expect(nested.warnings).toEqual([
      'Block "OUTER": 2 circle(s) are stretched to ovals by unequal X/Y scale (of this block reference or of one inside it) and got no hole dimension.',
    ]);
    // An ellipse that was drawn as an ellipse is not a stretched hole: no warning for it.
    const drawnOval: CadDocument = {
      ...doc,
      blocks: {
        ...doc.blocks,
        SLOT: { name: 'SLOT', basePoint: { x: 0, y: 0 }, entities: [{ ...oval.doc.entities[0], id: 'slot-1', type: 'ellipse', center: { x: 50, y: 25 }, rx: 8, ry: 4, rotation: 0 } as unknown as CadEntity] },
      },
      entities: doc.entities.map((e) => (e.type === 'insert' ? ({ ...e, blockName: 'SLOT' } as typeof e) : e)),
    };
    expect(autoDimensionDocument(drawnOval).warnings).toEqual([]);
    // A reference to a block the file does not contain.
    const gone = autoDimensionDocument(withInsert({ blockName: 'GONE' }));
    expect(gone.warnings[0]).toMatch(/Block "GONE" has no definition/);
    expect(gone.notes).toEqual(expect.arrayContaining(gone.warnings));

    // The tool passes the warning on, so a folder job counts the file as "with warnings to check".
    const ovalMgr = new AgentSessionManager();
    ovalMgr.setSessionDocument('default', withInsert({ scaleX: 2, scaleY: 1 }), { resetHistory: true });
    const warned = await executeAgentTool(ovalMgr, 'cad_auto_dimension', {});
    expect(warned.ok).toBe(true);
    expect(warned.data?.warnings).toHaveLength(1);
    expect(warned.summary).toMatch(/Check: Block "HOLES"/);
  });

  it('cad_auto_dimension reports a hole callout whose count no longer fits instead of keeping it silently', async () => {
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Counted', units: 'mm' });
    await executeAgentTool(mgr, 'cad_add_entities', {
      autoCreateLayers: true,
      entities: [
        { type: 'rect', x: 0, y: 0, width: 100, height: 50, layer: 'PARTS' },
        { type: 'circle', center: { x: 20, y: 25 }, radius: 5, layer: 'PARTS' },
        { type: 'circle', center: { x: 80, y: 25 }, radius: 5, layer: 'PARTS' },
      ],
    });
    const first = await executeAgentTool(mgr, 'cad_auto_dimension', {});
    expect(first.data?.holeGroups).toEqual([{ diameter: 10, count: 2 }]);
    const callouts = () => dimsOf(mgr.getDocument()).filter((d) => d.dimType === 'diameter');
    expect(callouts().map((d) => d.textOverride)).toEqual(['2x <>']);

    // A third hole of the same size is drawn; the callout on the drawing still says two.
    await executeAgentTool(mgr, 'cad_add_entities', { entities: [{ type: 'circle', center: { x: 40, y: 25 }, radius: 5, layer: 'PARTS' }] });
    const second = await executeAgentTool(mgr, 'cad_auto_dimension', {});
    expect(second.ok).toBe(true);
    expect(second.data?.holeGroups).toEqual([{ diameter: 10, count: 3 }]);
    expect(second.data?.warnings).toEqual([
      'The drawing already has a hole callout for 2 x ⌀10, but there are 3 holes of that size. Nothing was changed there: correct the callout, or run again with replaceExisting=true to renew all dimensions.',
    ]);
    expect(second.summary).toMatch(/Check: The drawing already has a hole callout for 2 x ⌀10/);
    // When that is all there is to say, the summary does not also claim that the dimensions are in place.
    const holesOnly = await executeAgentTool(mgr, 'cad_auto_dimension', { overall: false, holePositions: false });
    expect(holesOnly.summary).toBe(`Auto dimension: nothing added. Check: ${(second.data?.warnings as string[])[0]}`);
    expect(holesOnly.data?.notes).toEqual(second.data?.warnings);
    const everything = await executeAgentTool(mgr, 'cad_auto_dimension', {});
    expect(everything.summary).toBe(`Auto dimension: nothing added. The other dimensions are already in the drawing. Check: ${(second.data?.warnings as string[])[0]}`);
    // The old callout is kept and no second, contradicting one is put next to it.
    expect(callouts().map((d) => d.textOverride)).toEqual(['2x <>']);

    // The same when the new hole would have carried the callout (it is now the top-right-most one).
    await executeAgentTool(mgr, 'cad_add_entities', { entities: [{ type: 'circle', center: { x: 90, y: 40 }, radius: 5, layer: 'PARTS' }] });
    const third = await executeAgentTool(mgr, 'cad_auto_dimension', {});
    expect((third.data?.warnings as string[])[0]).toMatch(/for 2 x ⌀10, but there are 4 holes/);
    expect(callouts()).toHaveLength(1);

    // The remedy that the warning names works: one callout with the right count, no warning.
    const renewed = await executeAgentTool(mgr, 'cad_auto_dimension', { replaceExisting: true });
    expect(renewed.data?.warnings).toBeUndefined();
    expect(callouts().map((d) => d.textOverride)).toEqual(['4x <>']);
    // Holes that each have their own plain callout are complete as they are.
    const single = structuredClone(mgr.getDocument());
    const proto = callouts()[0];
    single.entities = [
      ...single.entities.filter((e) => e.type !== 'dimension'),
      ...single.entities
        .filter((e): e is Extract<CadEntity, { type: 'circle' }> => e.type === 'circle')
        .map((c, i) => ({ ...proto, id: `own-${i}`, textOverride: undefined, p1: { ...c.center }, p2: { x: c.center.x + c.radius, y: c.center.y } })),
    ];
    const kept = autoDimensionDocument(single, { overall: false, holePositions: false });
    expect(kept.warnings).toEqual([]);
    expect(kept.added).toBe(0);
    expect(kept.notes).toEqual(['The drawing already has these dimensions — nothing added.']);
  });

  it('cad_auto_dimension reads a hole count however the callout writes it, and sees a callout that belongs to a block', async () => {
    expect(calloutCount(undefined)).toBe(1);
    expect(calloutCount('<>')).toBe(1);
    expect(calloutCount('⌀10 H7')).toBe(1);
    for (const [text, count] of [
      ['2x <>', 2],
      ['6×<>', 6],
      ['(3 x) <>', 3],
      ['<> 4X', 4],
      ['4x ⌀10 THRU', 4],
      ['{\\H2.5x;\\A1;4x <>}', 4],
      ['<>\\P2 PL', 2],
      ['<> 2 HOLES', 2],
      ['⌀10 (4 PLACES)', 4],
      ['2 huller', 2],
      ['4-<>', 4],
      ['4 - ⌀10', 4],
      ['4x <> TYP', 4],
      ['1/2-13 UNC 4X', 4],
      ['<> 4 OFF', 4],
      ['<> 2 NOS', 2],
      ['<> 2 POS', 2],
      ['(4-⌀10)', 4],
    ] as const) {
      expect(calloutCount(text), text).toBe(count);
    }
    // A number of its own that cannot be told from a count: not guessed.
    for (const text of ['M8x1.25', '2x10', '<> x4', '0x <>']) expect(calloutCount(text), text).toBeNull();
    // "Typical": one callout for every hole of that size, without a number to compare.
    for (const text of ['<> TYP', '<> (TYP 4)', '⌀10 TYPICAL', '<> EQ SP', '<> typ.']) expect(calloutCount(text), text).toBeNull();
    for (const text of ['<> TYPE A', '⌀10 EQUIPMENT', '<> THRU', '⌀10.5 H7', '<> +0.1', 'Ø 10', '%%c 10', '⌀ 12 THRU', 'Ø 10,5 H7']) expect(calloutCount(text), text).toBe(1);
    // A number that is something else (a depth), or a count in words: not taken for "one hole".
    for (const text of ['<> DEEP 10 - ⌀6', '<> DP 5', '<> FOUR HOLES', '<> (SEE NOTE 3)', 'Ø 10 DP 5']) expect(calloutCount(text), text).toBeNull();

    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Library part', units: 'mm' });
    await executeAgentTool(mgr, 'cad_add_entities', {
      autoCreateLayers: true,
      entities: [
        { type: 'rect', x: 0, y: 0, width: 100, height: 50, layer: 'PARTS' },
        { type: 'circle', center: { x: 20, y: 25 }, radius: 5, layer: 'PARTS' },
        { type: 'circle', center: { x: 80, y: 25 }, radius: 5, layer: 'PARTS' },
        { type: 'circle', center: { x: 50, y: 25 }, radius: 5, layer: 'PARTS' },
      ],
    });
    const holesOnly = { overall: false, holePositions: false } as const;
    const withCallout = autoDimensionDocument(mgr.getDocument(), holesOnly).doc;
    const callout = dimsOf(withCallout).find((d) => d.dimType === 'diameter')!;
    expect(callout.textOverride).toBe('3x <>');
    const reworded = (text: string): CadDocument => ({ ...withCallout, entities: withCallout.entities.map((e) => (e.id === callout.id ? { ...callout, textOverride: text } : e)) });
    // The count is the same, only written as an imported drawing writes it: complete, nothing to check.
    for (const text of ['{\\A1;3x <>}', '<> (3 PLACES)', 'M10x1.5', '3-<>', '<> TYP', '<> 3 OFF', '<> DEEP 10 - ⌀6']) {
      const res = autoDimensionDocument(reworded(text), holesOnly);
      expect([res.added, res.warnings], text).toEqual([0, []]);
    }
    expect(autoDimensionDocument(reworded('<> 2 HOLES'), holesOnly).warnings[0]).toMatch(/for 2 x ⌀10, but there are 3 holes/);
    // A plain diameter written with a blank after its sign is one hole, so the two holes without a callout are reported.
    expect(autoDimensionDocument(reworded('Ø 10'), holesOnly).warnings[0]).toMatch(/for 1 x ⌀10, but there are 3 holes/);

    // Two of the holes and their "2x" callout are one block (a library part that carries its own dimension).
    const blocked = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'create_block',
      blockName: 'PAIR',
      entityIds: mgr.getDocument().entities.filter((e) => e.type === 'circle' && e.center.x !== 50).map((e) => e.id),
      removeOriginals: true,
    });
    expect(blocked.ok, blocked.error).toBe(true);
    const base = mgr.getDocument();
    const blockDoc = (move: number, third: boolean): CadDocument => ({
      ...base,
      layers: withCallout.layers,
      dimStyle: withCallout.dimStyle,
      blocks: { ...base.blocks, PAIR: { ...base.blocks.PAIR, entities: [...base.blocks.PAIR.entities, { ...callout, id: 'pair-callout', textOverride: '2x <>' }] } },
      entities: base.entities
        .filter((e) => third || e.type !== 'circle')
        .map((e) => (e.type === 'insert' ? { ...e, position: { x: e.position.x, y: e.position.y + move } } : e.type === 'circle' ? { ...e, center: { x: 50, y: 25 + move } } : e)),
    });
    // The callout in the block says what is true: no second callout at the top level, also where the block was moved to.
    for (const move of [0, 10]) {
      const res = autoDimensionDocument(blockDoc(move, false), holesOnly);
      expect(res.holeGroups).toEqual([{ diameter: 10, count: 2 }]);
      expect([res.added, res.warnings, res.skippedDuplicates], `moved ${move}`).toEqual([0, [], 1]);
    }
    // A third hole of that size outside the block: reported, with the place to correct it.
    const warning =
      'The drawing already has a hole callout for 2 x ⌀10 (inside block "PAIR"), but there are 3 holes of that size. ' +
      'Nothing was changed there: correct the callout in the block (replaceExisting does not renew a dimension that belongs to a block).';
    expect(autoDimensionDocument(blockDoc(0, true), holesOnly).warnings).toEqual([warning]);
    const renewed = autoDimensionDocument(blockDoc(0, true), { ...holesOnly, replaceExisting: true });
    expect([renewed.added, renewed.warnings]).toEqual([0, [warning]]);
    // Callouts in the block and in the drawing that do not add up: the warning names both places to look.
    const fourth = { ...mgr.getDocument().entities.find((e) => e.type === 'circle')!, id: 'fourth', center: { x: 50, y: 40 } } as CadEntity;
    const own = { ...callout, id: 'own-callout', textOverride: undefined, p1: { x: 50, y: 25 }, p2: { x: 55, y: 25 } } as CadEntity;
    const mixedDoc = blockDoc(0, true);
    const mixed = autoDimensionDocument({ ...mixedDoc, entities: [...mixedDoc.entities, fourth, own] }, holesOnly);
    expect(mixed.warnings).toEqual([
      'The drawing already has 2 hole callouts for 3 x ⌀10 (1 of them inside block "PAIR"), but there are 4 holes of that size. ' +
        "Nothing was changed there: correct the callouts, in the drawing or in the block (replaceExisting renews the drawing's own dimensions, not one that belongs to a block).",
    ]);
  });

  it('cad_auto_dimension updates the drawing as one undo step and reports the holes', async () => {
    const mgr = await plateSession(false);
    const before = mgr.getDocument().entities.length;
    const res = await executeAgentTool(mgr, 'cad_auto_dimension', {});
    expect(res.ok, res.error).toBe(true);
    expect(res.mutated).toBe(true);
    expect(res.summary).toMatch(/Overall size 200 x 100 mm/);
    expect(res.summary).toMatch(/4x ⌀10/);
    const centers = mgr.getDocument().entities.filter(e => e.layer === 'CENTER' && e.type === 'line');
    expect(centers).toHaveLength(10); // Four crosses, plus both symmetry axes through the central hole.
    expect(res.data?.centerLinesAdded).toBe(centers.length);
    expect(mgr.getDocument().entities.length).toBe(before + Number(res.data?.added) + centers.length);

    await executeAgentTool(mgr, 'cad_undo_redo', { action: 'undo' });
    expect(mgr.getDocument().entities.length).toBe(before);

    const bad = await executeAgentTool(mgr, 'cad_auto_dimension', { textHeight: -1 });
    expect(bad.ok).toBe(false);
    const empty = new AgentSessionManager();
    await executeAgentTool(empty, 'cad_new_drawing', {});
    const none = await executeAgentTool(empty, 'cad_auto_dimension', {});
    expect(none.ok).toBe(false);
    expect(none.mutated).not.toBe(true);
  });

  it('blocks laser changes and every split output before the first write, but permits inspection', async () => {
    const doc = (await plateSession(true)).getDocument();
    const toolpaths = applyKerfToolpathPlan(doc, planKerfToolpaths(doc, [doc.entities[0].id], 1));
    expect(toolpaths.entities.some(e => e.camKerf)).toBe(true);
    const mgr = new AgentSessionManager(toolpaths);
    const disk = makeDisk({ 'existing.dxf': 'original' });
    const before = structuredClone(mgr.getDocument());
    for (const [tool, args] of [
      ['cad_laser_cleanup', { exportPath: 'existing.dxf', overwrite: true, apply: false }],
      ['cad_laser_cleanup', {}],
      ['cad_split_parts', { outputDir: 'parts', bom: true }],
    ] as const) {
      const result = await executeAgentTool(mgr, tool, args, disk.io);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/CAM.*twice/);
      expect(result.mutated).not.toBe(true);
      expect(disk.writes).toEqual([]);
      expect(disk.text('existing.dxf')).toBe('original');
      expect(mgr.getDocument()).toEqual(before);
    }
    expect((await executeAgentTool(mgr, 'cad_split_parts', {}, disk.io)).ok).toBe(true);
    expect((await executeAgentTool(mgr, 'cad_laser_cleanup', { apply: false }, disk.io)).ok).toBe(true);
    expect(disk.writes).toEqual([]);
    expect(mgr.getDocument()).toEqual(before);
  });

  it('cad_laser_cleanup removes text and dimensions, keeps the cut contours and writes a cutter-ready DXF', async () => {
    const mgr = await plateSession(true);
    const disk = makeDisk({ 'C:\\Jobs\\out\\taken.dxf': 'ORIGINAL' });

    const report = await executeAgentTool(mgr, 'cad_laser_cleanup', { apply: false }, disk.io);
    expect(report.ok, report.error).toBe(true);
    expect(report.mutated).toBe(false);
    expect(mgr.getDocument().entities.some((e) => e.type === 'text')).toBe(true);

    const res = await executeAgentTool(mgr, 'cad_laser_cleanup', { exportPath: 'C:\\Jobs\\out\\plate.dxf' }, disk.io);
    expect(res.ok, res.error).toBe(true);
    expect(res.mutated).toBe(true);
    expect(res.data?.removedTotal).toBe(2);
    expect(res.data?.cutObjects).toBe(6);
    expect(res.data?.closedContours).toBe(6);
    expect(res.data?.openContours).toBe(0);
    const doc = mgr.getDocument();
    expect(doc.entities.some((e) => e.type === 'text' || e.type === 'dimension')).toBe(false);
    expect(doc.entities).toHaveLength(6);

    const dxf = disk.text('C:\\Jobs\\out\\plate.dxf');
    expect(dxf).toMatch(/SECTION/);
    expect(dxf).toMatch(/CUT/);
    expect(dxf).not.toMatch(/PLATE A/);

    // Undo restores the workshop drawing.
    await executeAgentTool(mgr, 'cad_undo_redo', { action: 'undo' });
    expect(mgr.getDocument().entities).toHaveLength(8);

    // Existing files are only replaced on request, and only .dxf is accepted.
    const taken = await executeAgentTool(mgr, 'cad_laser_cleanup', { exportPath: 'C:\\Jobs\\out\\taken.dxf' }, disk.io);
    expect(taken.ok).toBe(false);
    expect(taken.error).toMatch(/already exists/);
    expect(disk.text('C:\\Jobs\\out\\taken.dxf')).toBe('ORIGINAL');
    const wrongExt = await executeAgentTool(mgr, 'cad_laser_cleanup', { exportPath: 'C:\\Jobs\\out\\plate.svg' }, disk.io);
    expect(wrongExt.ok).toBe(false);
  });

  it('cad_laser_cleanup refuses an empty drawing and a result without cut geometry', async () => {
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', {});
    const empty = await executeAgentTool(mgr, 'cad_laser_cleanup', {});
    expect(empty.ok).toBe(false);
    expect(empty.summary).toMatch(/empty/i);

    await executeAgentTool(mgr, 'cad_add_entities', {
      autoCreateLayers: true,
      entities: [{ type: 'text', position: { x: 0, y: 0 }, text: 'ONLY TEXT', height: 5, layer: 'TEXT' }],
    });
    const nothingLeft = await executeAgentTool(mgr, 'cad_laser_cleanup', {});
    expect(nothingLeft.ok).toBe(false);
    expect(nothingLeft.mutated).toBe(false);
    expect(mgr.getDocument().entities).toHaveLength(1);
  });

  it('cad_list_files lists drawings, filters extensions and points at sub-folders', async () => {
    const disk = makeDisk({
      'C:\\Jobs\\a.dxf': 'x',
      'C:\\Jobs\\b.DWG': 'x',
      'C:\\Jobs\\notes.txt': 'x',
      'C:\\Jobs\\sub\\c.dxf': 'x',
    });
    const flat = await executeAgentTool(new AgentSessionManager(), 'cad_list_files', { dir: 'C:\\Jobs' }, disk.io);
    expect(flat.ok, flat.error).toBe(true);
    const names = (flat.data?.files as Array<{ name: string }>).map((f) => f.name).sort();
    expect(names).toEqual(['a.dxf', 'b.DWG']);
    expect(flat.data?.folders).toEqual(['C:\\Jobs\\sub']);

    const deep = await executeAgentTool(new AgentSessionManager(), 'cad_list_files', { dir: 'C:\\Jobs', recursive: true, extensions: ['.dxf'] }, disk.io);
    expect((deep.data?.files as Array<{ name: string }>).map((f) => f.name).sort()).toEqual(['a.dxf', 'c.dxf']);

    const emptyDir = await executeAgentTool(new AgentSessionManager(), 'cad_list_files', { dir: 'C:\\Jobs\\sub\\none' }, disk.io);
    expect(emptyDir.ok).toBe(true);
    expect(emptyDir.summary).toMatch(/No drawing files/);

    const noHost = await executeAgentTool(new AgentSessionManager(), 'cad_list_files', { dir: 'C:\\Jobs' });
    expect(noHost.ok).toBe(false);
    const noDir = await executeAgentTool(new AgentSessionManager(), 'cad_list_files', {}, disk.io);
    expect(noDir.ok).toBe(false);
  });

  it('cad_batch cleans a whole folder for the laser, leaves the originals alone and reports every file', async () => {
    const dxf = await plateDxf(true);
    const disk = makeDisk({
      'C:\\Jobs\\plate-a.dxf': dxf,
      'C:\\Jobs\\plate-b.dxf': dxf,
      'C:\\Jobs\\broken.dxf': 'this is not a drawing',
      'C:\\Jobs\\readme.txt': 'not a drawing',
    });
    const mgr = await plateSession(false);
    const ownDocBefore = mgr.getDocument();
    const progress: Array<{ index: number; total: number; ok: boolean; hasDoc: boolean }> = [];
    const io: AgentHostIO = {
      ...disk.io,
      onDocumentMutated: () => {
        throw new Error('a batch must never touch the drawing in the window');
      },
      onBatchProgress: (info) => {
        progress.push({ index: info.index, total: info.total, ok: info.ok, hasDoc: Boolean(info.doc) });
      },
    };

    const res = await executeAgentTool(mgr, 'cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }], output: { suffix: '_laser' } }, io);
    expect(res.ok, res.error).toBe(true);
    expect(res.mutated).toBe(false);
    expect(res.data?.outputDir).toBe('C:\\Jobs\\desk2d-output');
    expect(res.data?.total).toBe(3);
    expect(res.data?.succeeded).toBe(2);
    expect(res.data?.failed).toBe(1);
    const rows = res.data?.results as Array<{ file: string; ok: boolean; output?: string; error?: string }>;
    expect(rows.find((r) => r.file.endsWith('broken.dxf'))?.ok).toBe(false);
    expect(rows.find((r) => r.file.endsWith('broken.dxf'))?.error).toBeTruthy();
    expect(rows.find((r) => r.file.endsWith('plate-a.dxf'))?.output).toBe('C:\\Jobs\\desk2d-output\\plate-a_laser.dxf');

    // Originals are byte-identical; the outputs are cutter-ready (no text).
    expect(disk.text('C:\\Jobs\\plate-a.dxf')).toBe(dxf);
    expect(disk.text('C:\\Jobs\\desk2d-output\\plate-a_laser.dxf')).not.toMatch(/PLATE A/);
    expect(disk.text('C:\\Jobs\\desk2d-output\\plate-b_laser.dxf')).toMatch(/CUT/);
    expect(disk.files.has('C:\\Jobs\\desk2d-output\\broken_laser.dxf')).toBe(false);
    expect(mgr.getDocument()).toBe(ownDocBefore);
    expect(progress).toHaveLength(3);
    expect(progress.every((p) => p.total === 3)).toBe(true);

    // Running it again never replaces the first results unless asked.
    const second = await executeAgentTool(mgr, 'cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }], output: { suffix: '_laser' } }, io);
    expect(second.ok).toBe(false);
    expect((second.data?.results as Array<{ error?: string }>)[1].error).toMatch(/already exists/);
    const third = await executeAgentTool(
      mgr,
      'cad_batch',
      { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }], output: { suffix: '_laser', overwrite: true } },
      io,
    );
    expect(third.data?.succeeded).toBe(2);
  });

  it('cad_batch dimensions explicit files into another format and validates its input', async () => {
    const dxf = await plateDxf(false);
    const disk = makeDisk({ 'C:\\Parts\\p1.dxf': dxf });
    const mgr = new AgentSessionManager();

    const res = await executeAgentTool(
      mgr,
      'cad_batch',
      { files: ['C:\\Parts\\p1.dxf'], steps: [{ tool: 'cad_auto_dimension', arguments: { holePositions: false } }], output: { dir: 'C:\\Out', format: 'f2d' } },
      disk.io,
    );
    expect(res.ok, res.error).toBe(true);
    const saved = JSON.parse(disk.text('C:\\Out\\p1.f2d'));
    const entities = (saved.document?.entities ?? saved.entities) as Array<{ type: string }>;
    expect(entities.filter((e) => e.type === 'dimension')).toHaveLength(4);

    const forbidden = await executeAgentTool(mgr, 'cad_batch', { files: ['C:\\Parts\\p1.dxf'], steps: [{ tool: 'cad_save_or_export' }] }, disk.io);
    expect(forbidden.ok).toBe(false);
    expect(forbidden.error).toMatch(/not allowed in a batch/);
    const noSource = await executeAgentTool(mgr, 'cad_batch', { steps: [{ tool: 'cad_auto_dimension' }] }, disk.io);
    expect(noSource.ok).toBe(false);
    const badSuffix = await executeAgentTool(
      mgr,
      'cad_batch',
      { files: ['C:\\Parts\\p1.dxf'], steps: [{ tool: 'cad_auto_dimension' }], output: { suffix: '..\\x' } },
      disk.io,
    );
    expect(badSuffix.ok).toBe(false);
    const emptyFolder = await executeAgentTool(mgr, 'cad_batch', { dir: 'C:\\Nothing', steps: [{ tool: 'cad_auto_dimension' }] }, disk.io);
    expect(emptyFolder.ok).toBe(false);
    expect(emptyFolder.summary).toMatch(/Nothing was done/);
    const noFiles = await executeAgentTool(mgr, 'cad_batch', { files: ['C:\\Parts\\p1.dxf'], steps: [{ tool: 'cad_auto_dimension' }] });
    expect(noFiles.ok).toBe(false);
  });

  it('cad_batch returns in time for the AI app and says how to go on with the rest', async () => {
    const dxf = await plateDxf(true);
    const disk = makeDisk({ 'C:\\Jobs\\a.dxf': dxf, 'C:\\Jobs\\b.dxf': dxf, 'C:\\Jobs\\c.dxf': dxf });
    const mgr = new AgentSessionManager();
    // Every file "takes" 30 seconds to read.
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const slow: AgentHostIO = {
      ...disk.io,
      readBinaryFile: (filePath) => {
        now += 30_000;
        return disk.io.readBinaryFile!(filePath);
      },
      readTextFile: (filePath) => {
        now += 30_000;
        return disk.io.readTextFile!(filePath);
      },
    };
    try {
      const steps = [{ tool: 'cad_laser_cleanup' }];
      const first = await executeAgentTool(mgr, 'cad_batch', { dir: 'C:\\Jobs', steps, output: { suffix: '_laser' } }, slow);
      expect(first.ok, first.error).toBe(true);
      expect(first.summary).toMatch(/^Batch paused: 2 of 3 file\(s\) written/);
      expect(first.summary).toMatch(/data\.next/);
      expect(first.data?.succeeded).toBe(2);
      expect(first.data?.remaining).toBe(1);
      expect(first.data?.next).toEqual({
        files: ['C:\\Jobs\\c.dxf'],
        steps,
        output: { suffix: '_laser', dir: 'C:\\Jobs\\desk2d-output' },
      });
      expect(disk.files.has('C:\\Jobs\\desk2d-output\\c_laser.dxf')).toBe(false);

      // The returned arguments finish the job in the same folder.
      const rest = await executeAgentTool(mgr, 'cad_batch', first.data?.next as Record<string, unknown>, slow);
      expect(rest.ok, rest.error).toBe(true);
      expect(rest.summary).toMatch(/^Batch finished: 1 of 1/);
      expect(rest.data?.remaining).toBeUndefined();
      expect(rest.data?.next).toBeUndefined();
      expect(disk.files.has('C:\\Jobs\\desk2d-output\\c_laser.dxf')).toBe(true);

      // A longer limit is the caller's choice and is carried along; nonsense is refused.
      const long = await executeAgentTool(
        mgr,
        'cad_batch',
        { dir: 'C:\\Jobs', steps, output: { suffix: '_long' }, maxSeconds: 70 },
        slow,
      );
      expect(long.data?.succeeded).toBe(3);
      expect(long.data?.next).toBeUndefined();
      const short = await executeAgentTool(mgr, 'cad_batch', { dir: 'C:\\Jobs', steps, output: { suffix: '_s' }, maxSeconds: 5 }, slow);
      expect((short.data?.next as { maxSeconds?: number }).maxSeconds).toBe(5);
      expect(short.data?.succeeded).toBe(1);
      const bad = await executeAgentTool(mgr, 'cad_batch', { dir: 'C:\\Jobs', steps, maxSeconds: 1 }, slow);
      expect(bad.ok).toBe(false);
      expect(bad.error).toMatch(/maxSeconds/);
    } finally {
      clock.mockRestore();
    }
  });

  it('cad_batch keeps equal file names apart across portions and does not call a pause a failure', async () => {
    const dxf = await plateDxf(true);
    const files = ['C:\\Jobs\\A\\part.dxf', 'C:\\Jobs\\B\\part.dxf', 'C:\\Jobs\\C\\part.dxf', 'C:\\Jobs\\C\\other.dxf'];
    const disk = makeDisk(Object.fromEntries(files.map((f) => [f, dxf])));
    let now = 5_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const tick = <T,>(value: T): T => {
      now += 30_000;
      return value;
    };
    const slow: AgentHostIO = {
      ...disk.io,
      readBinaryFile: (filePath) => disk.io.readBinaryFile!(tick(filePath)),
      readTextFile: (filePath) => disk.io.readTextFile!(tick(filePath)),
    };
    try {
      for (const overwrite of [false, true]) {
        const suffix = overwrite ? '_o' : '';
        const steps = [{ tool: 'cad_laser_cleanup' }];
        let args: Record<string, unknown> = { files, steps, output: { dir: 'C:\\Out', suffix, overwrite } };
        const outputs: string[] = [];
        let portions = 0;
        for (; portions < 5; portions++) {
          const res = await executeAgentTool(new AgentSessionManager(), 'cad_batch', args, slow);
          expect(res.ok, res.error).toBe(true);
          expect(res.data?.failed).toBe(0);
          outputs.push(...(res.data?.results as Array<{ output: string }>).map((r) => r.output));
          if (!res.data?.next) break;
          args = res.data.next as Record<string, unknown>;
        }
        expect(portions).toBe(1); // two portions of two files
        // Exactly the names one uninterrupted call gives: nothing met, nothing replaced.
        expect(outputs).toEqual([`part${suffix}.dxf`, `part${suffix}_2.dxf`, `part${suffix}_3.dxf`, `other${suffix}.dxf`].map((n) => `C:\\Out\\${n}`));
      }
      expect(disk.writes.filter((w, i, all) => all.findIndex((x) => x.path === w.path) !== i)).toEqual([]);
      // Only the names a file still to come could meet are carried along.
      const first = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { files, steps: [{ tool: 'cad_laser_cleanup' }], output: { dir: 'C:\\Out2' } }, slow);
      expect((first.data?.next as { output: { takenNames?: string[] } }).output.takenNames).toEqual(['part.dxf', 'part_2.dxf']);
      const bad = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { files, steps: [{ tool: 'cad_laser_cleanup' }], output: { dir: 'C:\\Out3', takenNames: 'part.dxf' } }, slow);
      expect(bad.ok).toBe(false);
      expect(bad.error).toMatch(/takenNames/);

      // A portion in which nothing succeeded yet is a pause, not "no file could be processed".
      const mixed = makeDisk({ 'C:\\Mix\\a-broken.dxf': 'not a drawing', 'C:\\Mix\\b.dxf': dxf });
      const slowMixed: AgentHostIO = {
        ...mixed.io,
        readBinaryFile: (filePath) => mixed.io.readBinaryFile!(tick(tick(filePath))),
        readTextFile: (filePath) => mixed.io.readTextFile!(tick(tick(filePath))),
      };
      const paused = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Mix', steps: [{ tool: 'cad_laser_cleanup' }] }, slowMixed);
      expect(paused.data?.succeeded).toBe(0);
      expect(paused.data?.failed).toBe(1);
      expect(paused.ok).toBe(true);
      expect(paused.error).toBeUndefined();
      expect(paused.summary).toMatch(/^Batch paused: 0 of 2/);
      const rest = await executeAgentTool(new AgentSessionManager(), 'cad_batch', paused.data?.next as Record<string, unknown>, slowMixed);
      expect(rest.data?.succeeded).toBe(1);
      // With nothing left and nothing done it is a failure.
      const none = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { files: ['C:\\Mix\\a-broken.dxf'], steps: [{ tool: 'cad_laser_cleanup' }] }, slowMixed);
      expect(none.ok).toBe(false);
      expect(none.error).toMatch(/No file could be processed/);
    } finally {
      clock.mockRestore();
    }
  });

  it('cad_batch refuses a folder whose listing is cut short instead of calling part of it done', async () => {
    const dxf = await plateDxf(true);
    const disk = makeDisk({ 'C:\\Deep\\top.dxf': dxf });
    const cut: AgentHostIO = {
      ...disk.io,
      listDirectory: async (dirPath, options) => ({ ...(await disk.io.listDirectory!(dirPath, options)), truncated: true }),
    };
    const res = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Deep', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }] }, cut);
    expect(res.ok).toBe(false);
    expect(res.summary).toMatch(/not every drawing was found\. Nothing was done\./);
    expect(res.error).toMatch(/once per sub-folder/);
    expect(disk.writes).toEqual([]);
  });

  it('cad_batch refuses a folder with a part it could not read, and says which', async () => {
    const dxf = await plateDxf(true);
    const disk = makeDisk({ 'C:\\Shared\\open\\a.dxf': dxf });
    const partly: AgentHostIO = {
      ...disk.io,
      listDirectory: async (dirPath, options) => ({ ...(await disk.io.listDirectory!(dirPath, options)), unreadable: ['C:\\Shared\\locked'] }),
    };
    const res = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Shared', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }] }, partly);
    expect(res.ok).toBe(false);
    expect(res.summary).toMatch(/1 folder\(s\) or entries in "C:\\Shared" could not be read, so not every drawing was found\. Nothing was done\./);
    expect(res.error).toContain('C:\\Shared\\locked');
    expect(disk.writes).toEqual([]);
    // The file list says so too, instead of looking complete.
    const listed = await executeAgentTool(new AgentSessionManager(), 'cad_list_files', { dir: 'C:\\Shared', recursive: true }, partly);
    expect(listed.ok).toBe(true);
    expect(listed.summary).toMatch(/1 drawing file\(s\).*1 folder\(s\) or entries could not be read/);
    expect(listed.data?.unreadable).toEqual(['C:\\Shared\\locked']);
  });

  it('cad_batch on a folder with sub-folders does not process the results of an earlier run again', async () => {
    const dxf = await plateDxf(true);
    const disk = makeDisk({ 'C:\\Prod\\p1.dxf': dxf, 'C:\\Prod\\sub\\p2.dxf': dxf });
    const run = (output?: Record<string, unknown>) =>
      executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Prod', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }], ...(output ? { output } : {}) }, disk.io);
    const first = await run();
    expect(first.ok, first.error).toBe(true);
    expect(disk.writes.map((w) => w.path)).toEqual(['C:\\Prod\\desk2d-output\\p1.dxf', 'C:\\Prod\\desk2d-output\\p2.dxf']);

    expect(first.data?.skippedEarlierResults).toBeUndefined();
    expect(first.summary).not.toMatch(/earlier run/);

    // The same request again, now allowed to replace: the two originals are processed, not the two results —
    // and the answer says what was left out, so files that only look like results are not lost silently.
    const again = await run({ overwrite: true });
    expect(again.data?.total).toBe(2);
    expect(again.data?.skippedEarlierResults).toBe(2);
    expect(again.summary).toMatch(/2 file\(s\) in a "desk2d-output" or output folder were taken for results of an earlier run and not processed/);
    expect((again.data?.results as Array<{ file: string }>).map((r) => r.file)).toEqual(['C:\\Prod\\p1.dxf', 'C:\\Prod\\sub\\p2.dxf']);
    expect(Array.from(disk.files.keys()).filter((p) => p.includes('desk2d-output')).sort()).toEqual([
      'C:\\Prod\\desk2d-output\\p1.dxf',
      'C:\\Prod\\desk2d-output\\p2.dxf',
    ]);

    // An output folder of the agent's own choice below the folder is left out the same way.
    const custom = await run({ dir: 'C:\\Prod\\Laser' });
    expect(custom.data?.total).toBe(2);
    const customAgain = await run({ dir: 'C:\\Prod\\Laser', overwrite: true });
    expect(customAgain.data?.total).toBe(2);
    expect(Array.from(disk.files.keys()).filter((p) => p.startsWith('C:\\Prod\\Laser\\')).sort()).toEqual(['C:\\Prod\\Laser\\p1.dxf', 'C:\\Prod\\Laser\\p2.dxf']);

    // Asked for the results folder itself (e.g. to dimension the cleaned files), its files are found.
    const onResults = await executeAgentTool(
      new AgentSessionManager(),
      'cad_batch',
      { dir: 'C:\\Prod\\desk2d-output', steps: [{ tool: 'cad_auto_dimension' }], output: { format: 'pdf' } },
      disk.io,
    );
    expect(onResults.data?.total).toBe(2);
    // A folder that only holds earlier results says so instead of "no drawings".
    const onlyResults = makeDisk({ 'C:\\Done\\desk2d-output\\x.dxf': dxf });
    const nothing = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Done', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }] }, onlyResults.io);
    expect(nothing.ok).toBe(false);
    expect(nothing.summary).toMatch(/1 file\(s\) in a "desk2d-output" or output folder were taken for results of an earlier run and are not processed again/);
  });

  it('cad_batch knows its output folder however the agent wrote it, and says when links were not followed', async () => {
    const dxf = await plateDxf(true);
    // The host's own way of resolving a path: relative to its folder limit, "." and ".." taken out.
    const resolvePath = async (raw: string) => {
      const abs = /^[A-Za-z]:[\\/]/.test(raw) ? raw : `C:\\Prod\\${raw}`;
      const parts: string[] = [];
      for (const part of abs.split(/[\\/]+/)) {
        if (part === '' || part === '.') continue;
        if (part === '..') parts.pop();
        else parts.push(part);
      }
      return parts.join('\\');
    };
    for (const spelling of ['C:\\Prod\\.\\Laser', 'C:\\Prod\\sub\\..\\Laser', 'Laser', 'C:/Prod/Laser/']) {
      const disk = makeDisk({ 'C:\\Prod\\part.dxf': dxf });
      const io: AgentHostIO = { ...disk.io, resolvePath };
      const run = () =>
        executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Prod', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }], output: { dir: spelling, overwrite: true } }, io);
      const first = await run();
      expect(first.ok, `${spelling}: ${first.error}`).toBe(true);
      expect(first.data?.outputDir).toBe('C:\\Prod\\Laser');
      const again = await run();
      expect(again.data?.total, spelling).toBe(1);
      expect(again.data?.skippedEarlierResults, spelling).toBe(1);
      expect(Array.from(disk.files.keys()).sort(), spelling).toEqual(['C:\\Prod\\Laser\\part.dxf', 'C:\\Prod\\part.dxf']);
    }
    // A paused job goes on in the same folder, spelled the host's way.
    const many = makeDisk({ 'C:\\Prod\\a.dxf': dxf, 'C:\\Prod\\b.dxf': dxf });
    let clock = 0;
    const realNow = Date.now;
    Date.now = () => (clock += 30_000);
    try {
      const withLinks: AgentHostIO = {
        ...many.io,
        resolvePath,
        listDirectory: async (dirPath, options) => ({ ...(await many.io.listDirectory!(dirPath, options)), skippedLinks: 3 }),
      };
      const paused = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Prod', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }], output: { dir: 'Laser' } }, withLinks);
      const next = paused.data?.next as { files: string[]; steps: unknown; output: { dir: string; leftOut?: unknown } };
      expect(next.output.dir).toBe('C:\\Prod\\Laser');
      // The last portion still says what the listing of the first one left out.
      expect(next.output.leftOut).toEqual({ links: 3 });
      const rest = await executeAgentTool(new AgentSessionManager(), 'cad_batch', next as unknown as Record<string, unknown>, withLinks);
      expect(rest.ok, rest.error).toBe(true);
      expect(rest.summary).toMatch(/^Batch finished: 1 of 1 .*3 link\(s\) to other folders or files were not followed/);
      expect(rest.data?.skippedLinks).toBe(3);
      await expect(
        executeAgentTool(new AgentSessionManager(), 'cad_batch', { ...next, output: { ...next.output, leftOut: { links: -1 } } } as unknown as Record<string, unknown>, withLinks),
      ).resolves.toMatchObject({ ok: false });
    } finally {
      Date.now = realNow;
    }
    // The output folder is named through a link: C:\LaserResults is a junction to C:\Prod\Out, below the listed folder.
    const linkedDisk = makeDisk({ 'C:\\Prod\\part.dxf': dxf });
    const throughLink = (p: string) => p.replace(/\//g, '\\').replace(/^C:\\LaserResults(?=\\|$)/i, 'C:\\Prod\\Out');
    const junction: AgentHostIO = {
      ...linkedDisk.io,
      resolvePath,
      realPath: async (p) => throughLink(p),
      readBinaryFile: (p) => linkedDisk.io.readBinaryFile!(throughLink(p)),
      readTextFile: (p) => linkedDisk.io.readTextFile!(throughLink(p)),
      writeTextFile: (p, content, options) => linkedDisk.io.writeTextFile!(throughLink(p), content, options),
      writeBinaryFile: (p, bytes, options) => linkedDisk.io.writeBinaryFile!(throughLink(p), bytes, options),
    };
    const viaLink = () =>
      executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Prod', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }], output: { dir: 'C:\\LaserResults', overwrite: true } }, junction);
    const firstViaLink = await viaLink();
    expect(firstViaLink.ok, firstViaLink.error).toBe(true);
    // Answers keep the name the agent gave; the file is where the link leads.
    expect(firstViaLink.data?.outputDir).toBe('C:\\LaserResults');
    expect(Array.from(linkedDisk.files.keys()).sort()).toEqual(['C:\\Prod\\Out\\part.dxf', 'C:\\Prod\\part.dxf']);
    const againViaLink = await viaLink();
    expect([againViaLink.data?.total, againViaLink.data?.skippedEarlierResults]).toEqual([1, 1]);
    // Without knowing where the link leads (an older host), the result would be taken for a drawing: that is the difference.
    const blind = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Prod', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }], output: { dir: 'C:\\LaserResults', overwrite: true } }, { ...junction, realPath: undefined });
    expect(blind.data?.total).toBe(2);
    // A listed folder that is itself reached through a link, and a host that cannot say where a path leads.
    const linkedRoot: AgentHostIO = { ...linkedDisk.io, resolvePath, realPath: async (p) => p.replace(/^C:\\Prod(?=\\|$)/i, 'D:\\Real\\Prod') };
    const rooted = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Prod', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }], output: { dir: 'D:\\Real\\Prod\\Out', overwrite: true } }, linkedRoot);
    expect([rooted.data?.total, rooted.data?.skippedEarlierResults]).toEqual([1, 2]);
    const failing: AgentHostIO = { ...linkedDisk.io, resolvePath, realPath: async () => Promise.reject(new Error('gone')) };
    const stillWorks = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Prod', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }], output: { dir: 'C:\\Prod\\Out', overwrite: true } }, failing);
    expect([stillWorks.ok, stillWorks.data?.total]).toEqual([true, 1]);

    // An output folder the host refuses is an error before any file is touched.
    const refusing: AgentHostIO = { ...many.io, resolvePath: async () => Promise.reject(new Error('Path is outside the allowed folder.')) };
    await expect(
      executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Prod', steps: [{ tool: 'cad_laser_cleanup' }], output: { dir: '..\\Elsewhere' } }, refusing),
    ).resolves.toMatchObject({ ok: false });

    // Links below the folder are not followed; the job and the file list say so.
    const linked: AgentHostIO = {
      ...many.io,
      listDirectory: async (dirPath, options) => ({ ...(await many.io.listDirectory!(dirPath, options)), skippedLinks: 2 }),
    };
    const done = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Prod', recursive: true, steps: [{ tool: 'cad_laser_cleanup' }], output: { suffix: '_l' } }, linked);
    expect(done.ok, done.error).toBe(true);
    expect(done.summary).toMatch(/2 link\(s\) to other folders or files were not followed/);
    expect(done.data?.skippedLinks).toBe(2);
    const listed = await executeAgentTool(new AgentSessionManager(), 'cad_list_files', { dir: 'C:\\Prod', recursive: true }, linked);
    expect(listed.summary).toMatch(/2 link\(s\) to other folders or files were not followed/);
    expect(listed.data?.skippedLinks).toBe(2);
  });

  it('cad_batch says at once that a read-only connection cannot write results', async () => {
    const dxf = await plateDxf(true);
    const disk = makeDisk({ 'C:\\Jobs\\a.dxf': dxf, 'C:\\Jobs\\b.dxf': dxf });
    let opened = 0;
    const readOnly: AgentHostIO = {
      ...disk.io,
      readOnly: true,
      readTextFile: async (p) => {
        opened++;
        return disk.io.readTextFile!(p);
      },
      readBinaryFile: async (p) => {
        opened++;
        return disk.io.readBinaryFile!(p);
      },
    };
    const res = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }] }, readOnly);
    expect(res.ok).toBe(false);
    expect(res.summary).toMatch(/read-only.*Nothing was done\./);
    expect(res.error).toMatch(/Read only/);
    expect(opened).toBe(0);
    expect(disk.writes).toEqual([]);
  });

  it('cad_batch stops after the current file when the AI app no longer waits', async () => {
    const dxf = await plateDxf(true);
    const disk = makeDisk({ 'C:\\Jobs\\a.dxf': dxf, 'C:\\Jobs\\b.dxf': dxf, 'C:\\Jobs\\c.dxf': dxf });
    let done = 0;
    const io: AgentHostIO = {
      ...disk.io,
      onBatchProgress: () => {
        done++;
      },
      isCancelled: () => done >= 1,
    };
    const res = await executeAgentTool(new AgentSessionManager(), 'cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }] }, io);
    expect(res.summary).toMatch(/^Batch stopped: 1 of 3/);
    expect(res.data?.remaining).toBe(2);
    expect((res.data?.next as { files: string[] }).files).toEqual(['C:\\Jobs\\b.dxf', 'C:\\Jobs\\c.dxf']);
    expect(disk.files.has('C:\\Jobs\\desk2d-output\\a.dxf')).toBe(true);
    expect(disk.files.has('C:\\Jobs\\desk2d-output\\b.dxf')).toBe(false);
  });

  it('cad_batch writes its own output even when a step exported a file on the way', async () => {
    const dxf = await plateDxf(true);
    const disk = makeDisk({ 'C:\\Jobs\\a.dxf': dxf });
    const res = await executeAgentTool(
      new AgentSessionManager(),
      'cad_batch',
      {
        dir: 'C:\\Jobs',
        steps: [{ tool: 'cad_laser_cleanup', arguments: { exportPath: 'C:\\Jobs\\side\\cut-only.dxf' } }, { tool: 'cad_auto_dimension' }],
      },
      disk.io,
    );
    expect(res.ok, res.error).toBe(true);
    const row = (res.data?.results as Array<{ output?: string }>)[0];
    expect(row.output).toBe('C:\\Jobs\\desk2d-output\\a.dxf');
    // The step's own file has the cut contours only; the batch output has the dimensions added after it.
    expect(disk.text('C:\\Jobs\\side\\cut-only.dxf')).not.toMatch(/DIMENSION/);
    expect(disk.text('C:\\Jobs\\desk2d-output\\a.dxf')).toMatch(/DIMENSION/);
  });

  it('cad_app_window and cad_close_drawing work without a window', async () => {
    const mgr = await plateSession(false);
    const win = await executeAgentTool(mgr, 'cad_app_window', { action: 'hide' });
    expect(win.ok).toBe(true);
    expect(win.data).toEqual({ available: false, visible: false });
    const bad = await executeAgentTool(mgr, 'cad_app_window', { action: 'minimize' });
    expect(bad.ok).toBe(false);

    const closed = await executeAgentTool(mgr, 'cad_close_drawing', {});
    expect(closed.ok).toBe(true);
    expect(mgr.getDocument().entities).toHaveLength(0);
  });
});

describe('MCP dispatcher: classic server vs desktop tools', () => {
  const call = async (dispatch: ReturnType<typeof createMcpDispatcher>, method: string, params?: unknown) =>
    (await dispatch({ jsonrpc: '2.0', id: 1, method, params })) as JsonRpcResponse;

  it('keeps desktop-only tools out of the classic server and serves the new prompts', async () => {
    const dispatch = createMcpDispatcher(new AgentSessionManager());
    const list = await call(dispatch, 'tools/list');
    const names = (list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(names).toHaveLength(14);
    expect(names).not.toContain('cad_batch');

    const unlisted = await call(dispatch, 'tools/call', { name: 'cad_app_window', arguments: { action: 'status' } });
    expect((unlisted.result as { isError: boolean }).isError).toBe(true);

    const prompts = await call(dispatch, 'prompts/list');
    const promptNames = (prompts.result as { prompts: Array<{ name: string }> }).prompts.map((p) => p.name);
    expect(promptNames).toEqual(expect.arrayContaining(['laser-ready-folder', 'dimension-folder', 'draw-from-image']));
    for (const [name, args, expected] of [
      ['laser-ready-folder', { folder: 'C:\\Jobs\\Laser' }, /C:\\Jobs\\Laser[\s\S]*cad_batch/],
      ['dimension-folder', { folder: 'C:\\Jobs\\Parts' }, /cad_auto_dimension/],
      ['draw-from-image', { size: 'overall width 120 mm' }, /120 mm/],
    ] as const) {
      const got = await call(dispatch, 'prompts/get', { name, arguments: args });
      expect(got.error, name).toBeUndefined();
      const text = (got.result as { messages: Array<{ content: { text: string } }> }).messages.map((m) => m.content.text).join('\n');
      expect(text, name).toMatch(expected);
    }
  });
});

describe('desktop MCP host — the engine inside an agent window', () => {
  function makeWindow(options: { guide?: boolean; guideCommand?: (cmd: string, mode: string) => Promise<string>; windowVisible?: boolean; paired?: boolean; startCommand?: (cmd: string) => Promise<void>; lang?: AppLanguage } = {}) {
    let nextId = 1;
    const blank = (name: string): AgentTabView => ({
      tabId: `tab${nextId++}`,
      doc: createBlankDocument(name, 'mm'),
      editRevision: 0,
      selectedIds: new Set<string>(),
      mutationBlockReason: null,
      dirty: false,
      fileName: `${name}.dxf`,
      isActive: true,
    });
    const tabs: AgentTabView[] = [blank('Drawing1')];
    const state = {
      tabs,
      activeId: tabs[0].tabId,
      logs: [] as string[],
      statuses: [] as DesktopMcpStatus[],
      activities: [] as AgentActivity[],
      applied: [] as Array<{ tabId: string; baseRevision: number; logSummary: string }>,
      previews: [] as string[],
      saved: [] as string[],
      refuseApply: null as string | null,
      onPreview: null as null | ((tab: AgentTabView) => void),
      finished: 0,
      visible: options.windowVisible ?? true,
      visibilityError: false,
      sent: [] as string[],
      requests: [] as Array<string | Error>,
      waiting: null as null | ((value: string | null) => void),
      rejectWaiting: null as null | ((err: Error) => void),
    };
    const disk = makeDisk();
    const view = (t: AgentTabView): AgentTabView => ({ ...t, isActive: t.tabId === state.activeId });
    const invoke = async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
      switch (cmd) {
        case 'mcp_next_request': {
          const next = state.requests.shift();
          if (next instanceof Error) throw next;
          if (next !== undefined) return next;
          return new Promise<string | null>((resolve, reject) => {
            state.waiting = resolve;
            state.rejectWaiting = reject;
          });
        }
        case 'mcp_send':
          state.sent.push(String(args?.line));
          return null;
        case 'mcp_finished':
          state.finished++;
          return null;
        case 'mcp_set_window_visible':
          state.visible = args?.visible === true;
          return state.visible;
        case 'mcp_is_window_visible':
          if (state.visibilityError) throw 'Could not read Desk2D window visibility';
          return state.visible;
        case 'mcp_write_file': {
          const bytes = Uint8Array.from(atob(String(args?.base64)), (c) => c.charCodeAt(0));
          const res = await disk.io.writeBinaryFile!(String(args?.path), bytes, { overwrite: args?.overwrite === true });
          return { path: res.resolvedPath, bytesWritten: res.bytesWritten, replaced: false };
        }
        case 'mcp_read_file': {
          const res = await disk.io.readBinaryFile!(String(args?.path));
          return { path: res.resolvedPath, base64: btoa(String.fromCharCode(...res.bytes)), bytes: res.bytes.length };
        }
        case 'mcp_list_dir':
          return disk.io.listDirectory!(String(args?.path), { recursive: args?.recursive === true });
        case 'mcp_resolve_path':
        case 'mcp_real_path':
          return String(args?.path).replace(/\//g, '\\').replace(/\\+$/, '');
        default:
          throw new Error(`unexpected command ${cmd}`);
      }
    };
    const host = startDesktopMcpHost({
      invoke,
      appVersion: '9.9.9',
      windowVisible: state.visible,
      paired: options.paired,
      guide: options.guide, guideCommand: options.guideCommand,
      startCommand: options.startCommand,
      getActiveTab: () => {
        const t = tabs.find((x) => x.tabId === state.activeId);
        return t ? view(t) : null;
      },
      getTab: (id) => {
        const t = tabs.find((x) => x.tabId === id);
        return t ? view(t) : null;
      },
      activateTab: (id) => {
        state.activeId = id;
      },
      applyDocument: (req) => {
        state.applied.push({ tabId: req.tabId, baseRevision: req.baseRevision, logSummary: req.logSummary });
        if (state.refuseApply) return { applied: false, reason: state.refuseApply };
        const t = tabs.find((x) => x.tabId === req.tabId);
        if (!t) return { applied: false, reason: 'Original drawing tab was closed.' };
        if (t.editRevision !== req.baseRevision) return { applied: false, reason: 'Drawing changed while AI was running.' };
        t.doc = req.nextDoc;
        t.editRevision += 1;
        t.dirty = true;
        return { applied: true, committedRevision: t.editRevision };
      },
      openTab: (doc, fileName) => {
        const only = tabs.length === 1 ? tabs[0] : null;
        const replaces = Boolean(only && !only.dirty && only.editRevision === 0 && only.doc.entities.length === 0);
        // As the window does: an unnamed agent drawing is named like "+ New" names a tab.
        const local = options.lang ? agentDrawingTabName(doc.name, fileName, replaces ? [] : tabs.map((x) => x.doc.name), options.lang) : null;
        if (local) doc = { ...doc, name: local };
        const t: AgentTabView = { ...blank(doc.name), doc, fileName: fileName ?? `${doc.name}.dxf` };
        if (replaces) tabs.splice(0, 1, t);
        else tabs.push(t);
        state.activeId = t.tabId;
        return { tabId: t.tabId, editRevision: t.editRevision };
      },
      closeTab: (id) => {
        const idx = tabs.findIndex((x) => x.tabId === id);
        if (idx < 0) return false;
        tabs.splice(idx, 1);
        if (tabs.length === 0) tabs.push(blank('Drawing1'));
        state.activeId = tabs[Math.max(0, idx - 1)].tabId;
        return true;
      },
      markTabSaved: (id, fileName) => {
        const t = tabs.find((x) => x.tabId === id);
        if (!t) return;
        t.dirty = false;
        t.fileName = fileName;
        state.saved.push(fileName);
      },
      showBatchPreview: (doc, fileName, reuseTabId, activate) => {
        state.previews.push(fileName);
        const idx = reuseTabId ? tabs.findIndex((x) => x.tabId === reuseTabId) : -1;
        const shown: AgentTabView = { ...blank(doc.name), doc, fileName: `AI batch · ${fileName}` };
        if (idx >= 0) tabs.splice(idx, 1, { ...shown, tabId: tabs[idx].tabId });
        else tabs.push(shown);
        const tab = idx >= 0 ? tabs[idx] : shown;
        if (activate) state.activeId = tab.tabId;
        state.onPreview?.(tab);
        return tab.tabId;
      },
      getVisibleBBox: () => null,
      log: (lines) => state.logs.push(...lines),
      onStatus: (s) => state.statuses.push(s),
      onActivity: (event) => state.activities.push(event),
    });
    let id = 100;
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
      const resp = (await host.dispatchForTest({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } })) as JsonRpcResponse;
      const result = resp.result as { isError: boolean; content: Array<{ type: string; text?: string; mimeType?: string }> };
      return { isError: result.isError, payload: JSON.parse(result.content[0].text ?? '{}') as AgentToolResult, content: result.content };
    };
    return { host, state, tabs, disk, tool };
  }

  it('discovers and dry-runs every catalog command through desktop MCP without changing the drawing', async () => {
    const { tool, tabs, state } = makeWindow();
    const seen: string[] = [];
    for (let offset = 0; offset < COMMAND_CATALOG.length; offset += 25) {
      const page = await tool('cad_commands', { offset });
      const { commands } = page.payload.data as { commands: { name: string }[] };
      seen.push(...commands.map(c => c.name));
    }
    expect(seen).toEqual(COMMAND_CATALOG.map(c => c.name));
    for (const name of seen) {
      const lookup = await tool('cad_commands', { query: name });
      expect(lookup.payload.data, name).toMatchObject({ commands: expect.arrayContaining([expect.objectContaining({ name })]) });
      const trial = await tool('cad_run_script', { script: name, preview: true });
      // Some commands need more arguments or a dialog, and must give an actionable error.
      expect(trial.payload.summary.length, name).toBeGreaterThan(0);
      expect(trial.payload.mutated, name).not.toBe(true);
    }
    expect(state.applied).toEqual([]);
    expect(tabs[0].editRevision).toBe(0);
  });

  it('previews, nests and splits actual geometry with no overwrite', async () => {
    const { tool, tabs, disk } = makeWindow();
    await tool('cad_add_entities', { autoCreateLayers: true, entities: [PLATE_ENTITIES[0]] });
    const options = { sheetWidth: 1000, sheetHeight: 500 };
    expect((await tool('cad_nest', options)).payload.data).toMatchObject({ placedCount: 1 });
    expect(tabs[0].editRevision).toBe(1);
    expect((await tool('cad_split_parts')).payload.ok).toBe(true);
    expect(disk.writes).toHaveLength(0);
    const output = { outputDir: 'out', bom: true };
    const split = await tool('cad_split_parts', output);
    expect(split.payload.ok, split.payload.error).toBe(true);
    expect(disk.writes).toHaveLength(2);
    expect((await tool('cad_split_parts', output)).payload.ok).toBe(false);
    expect((await tool('cad_nest', { ...options, apply: true })).payload.mutated).toBe(true);
    expect(tabs[0].editRevision).toBe(2);
    expect(tabs[0].doc.entities.length).toBeGreaterThan(1);
  });

  it('prevents guide edits even if the client ignores the enabled tool list', async () => {
    const guideCommand = vi.fn(async () => 'CIRCLE highlighted.');
    const { host, tabs, tool } = makeWindow({ paired: true, guide: true, guideCommand });
    for (const [name, args] of [['cad_start_command', { name: 'CIRCLE' }], ['cad_add_entities', { entities: PLATE_ENTITIES }],
      ['cad_run_script', { script: 'CIRCLE 0,0 1' }], ['cad_auto_dimension', {}], ['cad_batch', {}]]) {
      const result = await host.dispatchForTest({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name, arguments: args } });
      expect(result).toMatchObject({ error: { code: -32602 } });
    }
    expect((await tool('cad_start_command', { name: 'CIRCLE', mode: 'point' })).payload.ok).toBe(true);
    expect(guideCommand).toHaveBeenCalledOnce();
    expect(tabs[0].editRevision).toBe(0);
  });

  it('passes selected geometry to scripts and hands dialogs off only in visible windows', async () => {
    const startCommand = vi.fn(async () => {});
    const { tool, tabs } = makeWindow({ startCommand });
    await tool('cad_add_entities', { autoCreateLayers: true, entities: PLATE_ENTITIES.slice(0, 2) });
    const move = { script: 'MOVE 0,0 10,0', useSelection: true };
    expect((await tool('cad_run_script', move)).isError).toBe(true);
    const [first, second] = tabs[0].doc.entities;
    tabs[0].selectedIds = new Set([first.id]);
    expect((await tool('cad_run_script', move)).payload.mutated).toBe(true);
    expect(tabs[0].doc.entities[0]).not.toEqual(first);
    expect(tabs[0].doc.entities[1]).toEqual(second);
    expect((await tool('cad_start_command', { name: 'SPLITPARTS' })).payload.data).toEqual({ handoff: true, completed: false });
    expect((await makeWindow({ startCommand, windowVisible: false }).tool('cad_start_command', { name: 'LINE' })).isError).toBe(true);
    expect(startCommand).toHaveBeenCalledTimes(1);
  });

  it.each(['edit', 'selection', 'switch'])('pins paired drawing before the first tool and rejects a manual %s', async reason => {
    const { host, tabs, state } = makeWindow({ paired: true });
    if (reason === 'edit') tabs[0].editRevision++;
    if (reason === 'selection') tabs[0].selectedIds = new Set(['manual']);
    if (reason === 'switch') state.activeId = 'other';
    const msg = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'cad_new_drawing' } };
    expect(await host.dispatchForTest(msg)).toMatchObject({ error: { code: -32000 } });
    expect(await host.dispatchForTest({ ...msg, method: 'resources/read' })).toMatchObject({ error: { code: -32000 } });
    expect(tabs[0].tabId).toBe('tab1');
  });

  it('tracks own edits, blocks closing the shared view and cancels queued edits on stop', async () => {
    const { host, tool, tabs } = makeWindow({ paired: true });
    const add = { autoCreateLayers: true, entities: [PLATE_ENTITIES[0]] };
    expect((await tool('cad_add_entities', add)).payload.ok).toBe(true);
    expect((await tool('cad_get_ui_context')).payload.ok).toBe(true);
    expect((await tool('cad_close_drawing', { discardChanges: true })).isError).toBe(true);
    const named = { name: 'cad_add_entities', arguments: { ...add, sessionId: 'invisible' } };
    expect(await host.dispatchForTest({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: named })).toMatchObject({ error: { code: -32602 } });
    const queued = host.dispatchForTest({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'cad_add_entities', arguments: add } });
    host.stop();
    expect(await queued).toBeNull();
    expect(tabs[0].doc.entities).toHaveLength(1);
  });

  it('answers the handshake with the desktop tools', async () => {
    const { host } = makeWindow();
    const init = (await host.dispatchForTest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })) as JsonRpcResponse;
    const info = init.result as { serverInfo: { name: string; version: string }; protocolVersion: string; instructions: string };
    expect(info.serverInfo).toEqual({ name: 'desk2d', version: '9.9.9' });
    expect(info.protocolVersion).toBe('2025-06-18');
    expect(info.instructions).toMatch(/overwrite=true/);
    const list = (await host.dispatchForTest({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as JsonRpcResponse;
    const names = (list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(names).toHaveLength(27);
    expect(names).toEqual(expect.arrayContaining(['cad_batch', 'cad_app_window', 'cad_laser_cleanup', 'cad_create_working_drawing', 'cad_check_drawing']));
    host.stop();
  });

  it('draws into the tab the user sees: every edit is applied on the revision the agent read', async () => {
    const { host, state, tabs, tool } = makeWindow();

    // The agent can draw straight into the open drawing.
    const first = await tool('cad_add_entities', { autoCreateLayers: true, entities: [PLATE_ENTITIES[0]] });
    expect(first.isError, first.payload.error).toBe(false);
    expect(tabs[0].doc.entities).toHaveLength(1);
    expect(state.applied).toEqual([{ tabId: tabs[0].tabId, baseRevision: 0, logSummary: expect.stringMatching(/^AI agent ▸ /) }]);

    // The user edits by hand between two agent calls: the agent sees it and builds on it.
    const manual = structuredClone(tabs[0].doc);
    manual.entities = [...manual.entities, { ...manual.entities[0], id: 'manual-1' }];
    tabs[0].doc = manual;
    tabs[0].editRevision += 1;
    const summary = await tool('cad_inspect_summary');
    expect(JSON.stringify(summary.payload.data)).toMatch(/"entityCount":\s*2|"total":\s*2|"entities":\s*2/);
    const second = await tool('cad_add_entities', { entities: [PLATE_ENTITIES[1]] });
    expect(second.isError, second.payload.error).toBe(false);
    expect(tabs[0].doc.entities).toHaveLength(3);
    expect(tabs[0].doc.entities.some((e) => e.id === 'manual-1')).toBe(true);
    expect(state.applied[1].baseRevision).toBe(2);

    // The window refuses an edit (e.g. the block editor is open): the agent is told, nothing is lost.
    state.refuseApply = 'Close the Block Editor first.';
    const refused = await tool('cad_add_entities', { entities: [PLATE_ENTITIES[2]] });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.payload)).toMatch(/Close the Block Editor first/);
    expect(tabs[0].doc.entities).toHaveLength(3);
    state.refuseApply = null;
    const retry = await tool('cad_add_entities', { entities: [PLATE_ENTITIES[2]] });
    expect(retry.isError, retry.payload.error).toBe(false);
    expect(tabs[0].doc.entities).toHaveLength(4);

    expect(state.statuses.some((s) => s.state === 'working')).toBe(true);
    expect(state.statuses[state.statuses.length - 1].state).toBe('connected');
    expect(state.statuses[state.statuses.length - 1].calls).toBe(5);
    host.stop();
  });

  it('names an unnamed agent drawing like "+ New" does, and keeps that name through later edits (bank-f-052)', async () => {
    await loadAppLanguage('da');
    const { tabs, tool } = makeWindow({ lang: 'da' });
    expect((await tool('cad_new_drawing', { units: 'mm' })).isError).toBe(false);
    expect(tabs).toHaveLength(1);
    expect(tabs[0].doc.name).toBe('Tegning1');
    expect(tabs[0].fileName).toBe('Tegning1.dxf');
    // The agent's next edit is applied to the tab without renaming it back to "Drawing1".
    expect((await tool('cad_add_entities', { autoCreateLayers: true, entities: PLATE_ENTITIES })).isError).toBe(false);
    expect(tabs[0].doc.entities.length).toBeGreaterThan(0);
    expect(tabs[0].doc.name).toBe('Tegning1');
    // A second unnamed drawing takes the next free number; a named one keeps the agent's name.
    expect((await tool('cad_new_drawing', {})).isError).toBe(false);
    expect(tabs.map((t) => t.doc.name)).toEqual(['Tegning1', 'Tegning2']);
    expect((await tool('cad_new_drawing', { name: 'Bracket' })).isError).toBe(false);
    expect(tabs.map((t) => t.doc.name)).toEqual(['Tegning1', 'Tegning2', 'Bracket']);
  });

  it('opens new drawings as tabs, exports through the guarded file commands and closes tabs safely', async () => {
    const { host, state, tabs, disk, tool } = makeWindow();
    const created = await tool('cad_new_drawing', { name: 'Bracket', units: 'mm' });
    expect(created.isError, created.payload.error).toBe(false);
    expect(tabs).toHaveLength(1); // the untouched start drawing was replaced
    expect(tabs[0].doc.name).toBe('Bracket');
    expect(state.applied).toHaveLength(0);

    await tool('cad_add_entities', { autoCreateLayers: true, entities: PLATE_ENTITIES });
    expect(tabs[0].doc.entities).toHaveLength(6);

    // Unsaved work is never closed by accident.
    const keep = await tool('cad_close_drawing');
    expect(keep.isError).toBe(true);
    expect(keep.payload.summary).toMatch(/not saved/);
    expect(tabs[0].doc.entities).toHaveLength(6);

    // A picture or PDF of the drawing is an export, not a save: the tab stays unsaved work.
    const pdf = await tool('cad_save_or_export', { format: 'pdf', path: 'C:\\Out\\bracket.pdf' });
    expect(pdf.isError, pdf.payload.error).toBe(false);
    expect(tabs[0].dirty).toBe(true);
    expect(state.saved).toEqual([]);
    expect((await tool('cad_close_drawing')).isError).toBe(true);
    // Another session's file never marks the window's drawing as saved.
    await tool('cad_new_drawing', { sessionId: 'side', name: 'Side' });
    await tool('cad_save_or_export', { sessionId: 'side', format: 'dxf', path: 'C:\\Out\\side.dxf' });
    expect(tabs[0].dirty).toBe(true);

    const saved = await tool('cad_save_or_export', { format: 'dxf', path: 'C:\\Out\\bracket.dxf' });
    expect(saved.isError, saved.payload.error).toBe(false);
    expect(disk.text('C:\\Out\\bracket.dxf')).toMatch(/SECTION/);
    // Saved as a drawing file: the tab is clean and carries the file name, so no recovery copy is left behind.
    expect(tabs[0].dirty).toBe(false);
    expect(tabs[0].fileName).toBe('bracket.dxf');
    expect(state.saved).toEqual(['bracket.dxf']);
    const again = await tool('cad_save_or_export', { format: 'dxf', path: 'C:\\Out\\bracket.dxf' });
    expect(again.isError).toBe(true);
    expect(JSON.stringify(again.payload)).toMatch(/already exists/);

    const closed = await tool('cad_close_drawing');
    expect(closed.isError, closed.payload.error).toBe(false);
    expect(tabs).toHaveLength(1);
    expect(tabs[0].doc.entities).toHaveLength(0);

    // A file from disk opens as its own tab, named after the file.
    const opened = await tool('cad_open', { path: 'C:\\Out\\bracket.dxf' });
    expect(opened.isError, opened.payload.error).toBe(false);
    expect(tabs[tabs.length - 1].fileName).toBe('bracket.dxf');
    expect(tabs[tabs.length - 1].doc.entities).toHaveLength(6);
    // Undo cannot pull the previous drawing into the newly opened one.
    const undo = await tool('cad_undo_redo', { action: 'undo' });
    expect(tabs[tabs.length - 1].doc.entities).toHaveLength(6);
    expect(undo.payload.mutated).not.toBe(true);
    host.stop();
  });

  it('counts the drawing as saved only when the agent saved all of it', async () => {
    const { host, state, tabs, disk, tool } = makeWindow();
    await tool('cad_add_entities', { autoCreateLayers: true, entities: PLATE_ENTITIES });
    expect(tabs[0].dirty).toBe(true);

    // A laser clean-up export is the cut contours, not the drawing: with or without changing the drawing.
    const report = await tool('cad_laser_cleanup', { apply: false, exportPath: 'C:\\Out\\cut.dxf' });
    expect(report.isError, report.payload.error).toBe(false);
    expect(disk.files.has('C:\\Out\\cut.dxf')).toBe(true);
    const applied = await tool('cad_laser_cleanup', { exportPath: 'C:\\Out\\cut2.dxf' });
    expect(applied.isError, applied.payload.error).toBe(false);
    expect(tabs[0].dirty).toBe(true);
    expect(state.saved).toEqual([]);

    // A DXF that cannot hold everything (a leader becomes loose lines and text) is not "saved" either.
    await tool('cad_add_entities', {
      entities: [{ type: 'leader', points: [{ x: 0, y: 0 }, { x: 30, y: 30 }], text: 'weld here', layer: 'PARTS' }],
    });
    const lossy = await tool('cad_save_or_export', { format: 'dxf', path: 'C:\\Out\\with-leader.dxf' });
    expect(lossy.isError, lossy.payload.error).toBe(false);
    expect(tabs[0].dirty).toBe(true);
    expect(state.saved).toEqual([]);
    expect((await tool('cad_close_drawing')).isError).toBe(true);

    // The native format holds everything.
    const whole = await tool('cad_save_or_export', { format: 'f2d', path: 'C:\\Out\\with-leader.f2d' });
    expect(whole.isError, whole.payload.error).toBe(false);
    expect(tabs[0].dirty).toBe(false);
    expect(state.saved).toEqual(['with-leader.f2d']);
    host.stop();
  });

  it('reports a failed visibility check and recovers without repeating a stale window state', async () => {
    const { host, state, tool } = makeWindow({ windowVisible: true });
    state.visibilityError = true;
    const failed = await tool('cad_app_window', { action: 'status' });
    expect(failed.isError).toBe(true);
    expect(failed.payload.error).toMatch(/window visibility/);
    state.visibilityError = false;
    state.visible = false;
    expect((await tool('cad_app_window', { action: 'status' })).payload.data).toEqual({ available: true, visible: false });
    host.stop();
  });

  it('shows and hides the window on request and previews batch files only when visible', async () => {
    const { host, state, disk, tool } = makeWindow({ windowVisible: false });
    const status = await tool('cad_app_window', { action: 'status' });
    expect(status.payload.data).toEqual({ available: true, visible: false });

    const dxf = await plateDxf(true);
    disk.files.set('C:\\Jobs\\a.dxf', new TextEncoder().encode(dxf));
    const silent = await tool('cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }] });
    expect(silent.isError, silent.payload.error).toBe(false);
    expect(state.previews).toHaveLength(0);
    expect(state.logs.join('\n')).toMatch(/Batch 1\/1: a\.dxf — done/);

    const shown = await tool('cad_app_window', { action: 'show' });
    expect(shown.payload.data).toEqual({ available: true, visible: true });
    expect(state.visible).toBe(true);
    const visible = await tool('cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }], output: { overwrite: true } });
    expect(visible.isError, visible.payload.error).toBe(false);
    expect(state.previews).toEqual(['a.dxf']);
    expect(state.statuses[state.statuses.length - 1].windowVisible).toBe(true);
    host.stop();
  });

  it('requests a visual review for annotations, never for a plain rectangle or a read-only preview', async () => {
    const { host, tool, state } = makeWindow();
    await tool('cad_add_entities', { entities: [{ type: 'rect', x: 0, y: 0, width: 40, height: 20 }] });
    expect(state.statuses.at(-1)?.layoutWarning).toBeUndefined();
    await tool('cad_nest', { sheetWidth: 200, sheetHeight: 100 });
    expect(state.statuses.at(-1)?.layoutWarning).toBeUndefined();
    const result = await tool('cad_auto_dimension');
    expect(result.content.some(c => c.text?.includes('visualReview'))).toBe(true);
    await tool('cad_render_preview', { format: 'svg' });
    await tool('cad_inspect_summary');
    expect(state.statuses.at(-1)?.layoutWarning).toBe('missing');
    const response = await host.dispatchForTest({ jsonrpc: '2.0', id: 8, method: 'tools/call',
      params: { name: 'cad_inspect_summary', arguments: { visualReview: 'clear' } } });
    expect(response).toMatchObject({ error: { code: -32602 } });
    host.stop();
  });

  it('returns a PNG preview by default and SVG on request', async () => {
    const { host, tool } = makeWindow();
    await tool('cad_add_entities', { autoCreateLayers: true, entities: PLATE_ENTITIES });
    const svg = await tool('cad_render_preview', { format: 'svg' });
    expect(svg.isError, svg.payload.error).toBe(false);
    expect(svg.content.some((c) => c.type === 'image' && c.mimeType === 'image/svg+xml')).toBe(true);
    // No canvas in this test environment: the PNG request falls back without failing the call.
    const png = await tool('cad_render_preview');
    expect(png.isError, png.payload.error).toBe(false);
    host.stop();
  });

  it('only applies a paired part plan once and keeps missing visual checks visible', async () => {
    const { host, tool, state, tabs } = makeWindow({ paired: true });
    await tool('cad_add_entities', { autoCreateLayers: true, entities: PLATE_ENTITIES });
    const before = tabs[0].editRevision;
    const plan = await tool('cad_auto_dimension', { planOnly: true, strategy: 'chain' });
    expect(plan.payload.ok).toBe(true);
    expect(tabs[0].editRevision).toBe(before);
    const result = await tool('cad_auto_dimension', { preview: true, strategy: 'chain' });
    expect(result.payload.ok).toBe(true);
    expect(result.content.some(c => c.text?.includes('Do not redraw'))).toBe(true);
    expect(tabs[0].editRevision).toBe(before + 1);
    expect(state.statuses.at(-1)?.layoutWarning).toBe('missing');
    host.stop();
  });

  it('keeps an illustration unreviewed when the inline PNG cannot be rendered', async () => {
    const { host, tool, state, tabs } = makeWindow({ paired: true });
    const result = await tool('cad_add_entities', { preview: true, entities: [
      { type: 'truss', levels: [[0, 10], [10, 4], [40, 0]], arch: true },
      { type: 'facades', buildings: [[15, 5, 6]], mirrorX: 0 },
    ] });
    expect(result.payload.ok).toBe(true);
    expect(result.content.some(c => c.text?.includes('Do not redraw'))).toBe(true);
    expect(tabs[0].editRevision).toBe(1);
    expect(state.statuses.at(-1)?.layoutWarning).toBe('missing');
    host.stop();
  });

  it('pumps requests from the AI app, answers each one and reports a disconnect', async () => {
    const { host, state } = makeWindow();
    await Promise.resolve();
    state.requests.push(
      JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      '{ not json',
    );
    state.waiting?.(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Everything asked for so far is answered; then the AI app goes away.
    state.rejectWaiting?.(new Error('The AI app disconnected.'));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(state.sent).toHaveLength(2);
    expect(JSON.parse(state.sent[0])).toEqual({ jsonrpc: '2.0', id: 7, result: {} });
    expect(JSON.parse(state.sent[1]).error.code).toBe(-32700);
    expect(state.statuses[state.statuses.length - 1].state).toBe('disconnected');
    expect(state.logs.join('\n')).toMatch(/disconnected/i);
    host.stop();
  });

  it('stops work the AI app no longer waits for', async () => {
    const { host, state, disk } = makeWindow();
    const dxf = await plateDxf(true);
    for (const name of ['a', 'b', 'c']) disk.files.set(`C:\\Jobs\\${name}.dxf`, new TextEncoder().encode(dxf));
    await Promise.resolve();
    const call = (id: number, name: string, args: Record<string, unknown>) =>
      JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    state.requests.push(
      // A folder job, the notice that the AI app gave up on it, and a call that was given up before it started.
      call(5, 'cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }] }),
      call(6, 'cad_new_drawing', { name: 'Never' }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 5, reason: 'timeout' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 6 } }),
      call(7, 'cad_app_window', { action: 'status' }),
    );
    state.waiting?.(null);
    for (let i = 0; i < 200 && state.sent.length < 1; i++) await new Promise((resolve) => setTimeout(resolve, 10));

    // The folder job stopped after the file it was working on; the call that never started did nothing.
    expect(state.logs.join('\n')).toMatch(/Batch stopped: 1 of 3/);
    expect(disk.files.has('C:\\Jobs\\desk2d-output\\a.dxf')).toBe(true);
    expect(disk.files.has('C:\\Jobs\\desk2d-output\\b.dxf')).toBe(false);
    expect(state.logs.join('\n')).toMatch(/Skipped cad_new_drawing/);
    expect(state.tabs.some((t) => t.doc.name === 'Never')).toBe(false);
    // Cancelled requests get no answer; the next call runs and is answered as usual.
    expect(state.sent).toHaveLength(1);
    const info = JSON.parse(state.sent[0]);
    expect(info.id).toBe(7);
    expect(info.result.isError).toBe(false);
    host.stop();
  });

  it('starts nothing more and stops a folder job when the AI app disconnects', async () => {
    const { host, state, disk } = makeWindow();
    const dxf = await plateDxf(true);
    for (const name of ['a', 'b', 'c']) disk.files.set(`C:\\Jobs\\${name}.dxf`, new TextEncoder().encode(dxf));
    await Promise.resolve();
    const call = (id: number, name: string, args: Record<string, unknown>) =>
      JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    state.requests.push(
      call(5, 'cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }] }),
      call(6, 'cad_new_drawing', { name: 'Never' }),
      // The AI app goes away without a word while the folder job runs.
      new Error('The AI app disconnected.'),
    );
    state.waiting?.(null);
    for (let i = 0; i < 200 && !/Batch stopped/.test(state.logs.join('\n')); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(state.logs.join('\n')).toMatch(/Batch stopped: 1 of 3/);
    expect(disk.files.has('C:\\Jobs\\desk2d-output\\a.dxf')).toBe(true);
    expect(disk.files.has('C:\\Jobs\\desk2d-output\\b.dxf')).toBe(false);
    // The call that waited behind it never started, nothing is sent to an app that is gone,
    // and the window does not claim to be connected again.
    expect(state.tabs.some((t) => t.doc.name === 'Never')).toBe(false);
    expect(state.sent).toEqual([]);
    const last = state.statuses[state.statuses.length - 1];
    expect(last.state).toBe('disconnected');
    expect(last.lastAction).toMatch(/disconnected/);
    // The window is told once that everything that had started is done (a hidden one closes on that).
    expect(state.finished).toBe(1);
    host.stop();
  });

  it('does not start the rest of a batch of calls when the AI app disconnects during the first', async () => {
    const { host, state, disk } = makeWindow();
    const dxf = await plateDxf(true);
    for (const name of ['a', 'b', 'c']) disk.files.set(`C:\\Jobs\\${name}.dxf`, new TextEncoder().encode(dxf));
    await Promise.resolve();
    const call = (id: number, name: string, args: Record<string, unknown>) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    state.requests.push(
      // Several calls in one message: a folder job, then a new drawing and a save.
      JSON.stringify([
        call(1, 'cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }] }),
        call(2, 'cad_new_drawing', { name: 'StartedAfterDisconnect' }),
        call(3, 'cad_save_or_export', { format: 'dxf', path: 'C:\\Jobs\\late.dxf' }),
      ]),
      new Error('The AI app disconnected.'),
    );
    state.waiting?.(null);
    for (let i = 0; i < 200 && state.finished === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));

    expect(state.finished).toBe(1);
    expect(state.logs.join('\n')).toMatch(/Batch stopped: 1 of 3/);
    expect(state.tabs.some((t) => t.doc.name === 'StartedAfterDisconnect')).toBe(false);
    expect(disk.files.has('C:\\Jobs\\late.dxf')).toBe(false);
    expect(state.sent).toEqual([]);
    expect(state.statuses[state.statuses.length - 1].state).toBe('disconnected');
    host.stop();
  });

  it('forgets a "no longer waiting" notice for a request that is not waiting or running', async () => {
    const { host, state, disk } = makeWindow();
    const dxf = await plateDxf(true);
    for (const name of ['a', 'b']) disk.files.set(`C:\\Jobs\\${name}.dxf`, new TextEncoder().encode(dxf));
    await Promise.resolve();
    const cancel = (requestId: number) => JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } });
    const lines: string[] = [];
    // Hundreds of late notices (for calls that are long done or never existed) …
    for (let i = 0; i < 600; i++) lines.push(cancel(1000 + i));
    // … then a request that reuses one of those numbers: it runs and is answered,
    lines.push(JSON.stringify({ jsonrpc: '2.0', id: 1005, method: 'tools/call', params: { name: 'cad_app_window', arguments: { action: 'status' } } }));
    // … and a folder job that really is given up while it runs still stops.
    lines.push(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'cad_batch', arguments: { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }] } } }));
    lines.push(cancel(7));
    lines.push(JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'ping' }));
    state.requests.push(...lines);
    state.waiting?.(null);
    for (let i = 0; i < 200 && state.sent.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10));

    expect(state.sent.map((line) => JSON.parse(line).id)).toEqual([1005, 8]);
    // Given up while it waited behind the call before it, or after its first file: either way it did not go on.
    expect(state.logs.join('\n')).toMatch(/Skipped cad_batch|Batch stopped: 1 of 2/);
    expect(disk.files.has('C:\\Jobs\\desk2d-output\\b.dxf')).toBe(false);
    host.stop();
  });

  it('never replaces a batch preview the user started working in', async () => {
    const { host, state, tabs, disk, tool } = makeWindow();
    const dxf = await plateDxf(true);
    for (const name of ['a', 'b', 'c']) disk.files.set(`C:\\Jobs\\${name}.dxf`, new TextEncoder().encode(dxf));
    // The user edits the first preview while the next file is being processed.
    state.onPreview = (tab) => {
      if (tab.fileName.endsWith('a.dxf')) {
        tab.dirty = true;
        tab.editRevision = 1;
      }
    };
    const res = await tool('cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }] });
    expect(res.isError, res.payload.error).toBe(false);
    expect(state.previews).toEqual(['a.dxf', 'b.dxf', 'c.dxf']);
    expect(state.activities.filter(e => e.kind === 'batch')).toEqual(
      [1, 2, 3].map(done => ({ kind: 'batch', done, total: 3, ok: true })),
    );
    const previews = tabs.filter((t) => t.fileName.startsWith('AI batch'));
    // The edited one kept its tab and its changes; the untouched one was reused for the following file.
    expect(previews.map((t) => t.fileName)).toEqual(['AI batch · a.dxf', 'AI batch · c.dxf']);
    expect(previews[0].dirty).toBe(true);
    expect(previews[0].editRevision).toBe(1);

    // A later job does not take over a preview that is being edited as a block either.
    previews[1].mutationBlockReason = 'Block editor is open.';
    await tool('cad_batch', { files: ['C:\\Jobs\\b.dxf'], steps: [{ tool: 'cad_laser_cleanup' }], output: { suffix: '_again' } });
    expect(tabs.filter((t) => t.fileName.startsWith('AI batch')).map((t) => t.fileName)).toEqual([
      'AI batch · a.dxf',
      'AI batch · c.dxf',
      'AI batch · b.dxf',
    ]);
    host.stop();
  });

  it('reads a resource from the drawing as it is in the window now, without moving the user', async () => {
    const { host, state, tabs, tool } = makeWindow();
    const read = async (name: string) => {
      const resp = (await host.dispatchForTest({ jsonrpc: '2.0', id: 7, method: 'resources/read', params: { uri: `free2dcad://session/default/${name}` } })) as JsonRpcResponse;
      return (resp.result as { contents: Array<{ text: string }> }).contents[0].text;
    };
    await tool('cad_add_entities', { autoCreateLayers: true, entities: [PLATE_ENTITIES[0]] });
    expect(await read('document.f2d')).not.toContain('manual-1');

    // The user edits by hand, then works in another tab; the agent reads the resource without a tool call first.
    const manual = structuredClone(tabs[0].doc);
    manual.entities = [...manual.entities, { ...manual.entities[0], id: 'manual-1' }];
    tabs[0].doc = manual;
    tabs[0].editRevision += 1;
    const other: AgentTabView = { ...tabs[0], tabId: 'own-tab', doc: createBlankDocument('Own', 'mm'), editRevision: 0, fileName: 'Own.dxf' };
    tabs.push(other);
    state.activeId = other.tabId;
    expect(await read('document.f2d')).toContain('"manual-1"');
    expect(await read('summary.json')).toMatch(/"(entityCount|total|entities)":\s*2/);
    expect(state.activeId).toBe(other.tabId);
    host.stop();
  });

  it('shows batch previews in the background while the user works in another tab', async () => {
    const { host, state, tabs, disk, tool } = makeWindow();
    const dxf = await plateDxf(true);
    for (const name of ['a', 'b', 'c']) disk.files.set(`C:\\Jobs\\${name}.dxf`, new TextEncoder().encode(dxf));
    // Nothing of the user's own is open: the previews come into view, one after the other in the same tab.
    await tool('cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }] });
    const preview = tabs.find((t) => t.fileName === 'AI batch · c.dxf')!;
    expect(state.activeId).toBe(preview.tabId);

    // The user starts working in that preview: the next job's files open in a new tab, behind it.
    preview.dirty = true;
    preview.editRevision = 3;
    await tool('cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }], output: { suffix: '_2' } });
    expect(state.activeId).toBe(preview.tabId);
    expect(tabs.filter((t) => t.fileName.startsWith('AI batch')).map((t) => t.fileName)).toEqual(['AI batch · c.dxf', 'AI batch · c.dxf']);
    expect(tabs.find((t) => t.tabId === preview.tabId)!.editRevision).toBe(3);

    // The same when the user works in a drawing of their own.
    const own = tabs[0];
    own.dirty = true;
    own.editRevision = 1;
    state.activeId = own.tabId;
    await tool('cad_batch', { dir: 'C:\\Jobs', steps: [{ tool: 'cad_laser_cleanup' }], output: { suffix: '_3' } });
    expect(state.activeId).toBe(own.tabId);
    expect(state.previews).toHaveLength(9);
    host.stop();
  });
});

describe('Connect AI Agent texts', () => {
  const exePath = 'C:\\Program Files\\Desk2D\\desk2d.exe';
  /** A file of the repository as text (the project has no Node typings, so the module name is not a literal). */
  const readRepoFile = async (fromRoot: string): Promise<string> => {
    const fsModule = 'node:fs';
    const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (file: URL, encoding: 'utf8') => string };
    return readFileSync(new URL(`../../../${fromRoot}`, import.meta.url), 'utf8');
  };

  it('builds the message, the CLI line and the JSON for the same launch', () => {
    expect(buildAgentLaunchArgs({})).toEqual(['--mcp']);
    expect(buildAgentLaunchArgs({ silent: true, workspace: ' C:\\Jobs\\Laser Parts ' })).toEqual(['--mcp', '--silent', '--workspace', 'C:\\Jobs\\Laser Parts']);
    expect(buildAgentCommandLine({ exePath })).toBe('"C:\\Program Files\\Desk2D\\desk2d.exe" --mcp');
    expect(buildAgentCommandLine({ exePath, silent: true, workspace: 'C:\\Jobs\\Laser Parts' })).toBe(
      '"C:\\Program Files\\Desk2D\\desk2d.exe" --mcp --silent --workspace "C:\\Jobs\\Laser Parts"',
    );
    expect(buildAgentCliCommand('claude', { exePath })).toBe('claude mcp add --scope user desk2d -- "C:\\Program Files\\Desk2D\\desk2d.exe" --mcp');
    expect(buildAgentCliCommand('codex', { exePath, silent: true })).toBe('codex mcp add desk2d -- "C:\\Program Files\\Desk2D\\desk2d.exe" --mcp --silent');

    expect(buildAgentCodexToml({ exePath, silent: true })).toBe(
      '[mcp_servers.desk2d]\ncommand = "C:\\\\Program Files\\\\Desk2D\\\\desk2d.exe"\nargs = ["--mcp","--silent"]\ntool_timeout_sec = 600',
    );

    const json = JSON.parse(buildAgentMcpJson({ exePath, silent: true }));
    expect(json).toEqual({ mcpServers: { desk2d: { command: exePath, args: ['--mcp', '--silent'] } } });

    for (const lang of ['en', 'da'] as const) {
      const prompt = buildAgentConnectPrompt({ exePath, silent: true }, lang);
      expect(prompt).toContain(exePath);
      expect(prompt).toContain('--mcp --silent');
      expect(prompt).toContain('"desk2d"');
      expect(prompt).toContain('cad_batch');
      expect(prompt).toContain('T3 Code');
      expect(prompt).toMatch(/new thread|ny tråd/);
      // The two things a blind agent otherwise has to guess: every-folder scope and the `--` separator.
      expect(prompt).toContain('claude mcp add --scope user desk2d -- "');
      expect(prompt).toContain('codex mcp add desk2d -- "');
      expect(prompt).toContain('agy mcp add desk2d -- "');
      // The guide in the repository can be corrected without a new Desk2D release.
      expect(prompt).toContain(AGENT_SETUP_GUIDE_URL);
      // Codex runs the agent's shell in a sandbox: the agent must not fall back to starting the exe itself.
      expect(prompt).toMatch(/sandbox|sandkasse/);
      expect(prompt).toMatch(/Do not start desk2d\.exe|Start ikke desk2d\.exe/);
    }
    expect(buildAgentConnectPrompt({ exePath }, 'da')).toMatch(/Forbind Desk2D/);
    expect(buildAgentCliCommand('antigravity', { exePath })).toBe('agy mcp add desk2d -- "C:\\Program Files\\Desk2D\\desk2d.exe" --mcp');
    expect(AGENT_SETUP_GUIDE_URL).toMatch(/^https:\/\/raw\.githubusercontent\.com\/owskov\/Desk2D\/main\/docs\/AI_AGENT_SETUP\.md$/);
  });

  it('keeps the setup guide for agents in step with what Connect does', async () => {
    const guide = await readRepoFile('docs/AI_AGENT_SETUP.md');
    for (const text of [
      'claude mcp add --scope user desk2d -- "<exe>" --mcp',
      'codex mcp add desk2d -- "<exe>" --mcp',
      'agy mcp add desk2d -- "<exe>" --mcp',
      'claude_desktop_config.json',
      '~/.gemini/config/mcp_config.json',
      '~/.cursor/mcp.json',
      '"mcp__desk2d"',
      '"mcp(desk2d/*)"',
      'default_tools_approval_mode = "approve"',
      'tool_timeout_sec = 600',
      'data.next',
      '--mcp-connect <claude|claude-desktop|codex|antigravity|cursor>',
    ]) {
      expect(guide, text).toContain(text);
    }
    // No personal folders in a public file.
    expect(guide).not.toMatch(/C:\\Users\\|\/Users\/[a-z]/i);
  });

  it('shows a failure of the desktop shell in the language of the dialog', async () => {
    const locked = '[settings-locked] Cannot replace the settings file (is it read-only or open in another program?): Access is denied. (os error 5)';
    expect(localizeAgentConnectError(locked, 'en', 'Codex')).toBe(
      'Cannot replace the settings file (is it read-only or open in another program?): Access is denied. (os error 5)',
    );
    const da = localizeAgentConnectError(locked, 'da', 'Codex');
    expect(da).toBe('Indstillingsfilen for Codex kunne ikke erstattes (adgang nægtet). Er den skrivebeskyttet eller åben i et andet program?');
    expect(da).not.toMatch(/Cannot|denied|settings/);
    expect(localizeAgentConnectError('[settings-write] Cannot write the settings file: x (os error 999)', 'da', 'Cursor')).toBe(
      'Indstillingsfilen for Cursor kunne ikke skrives (systemfejl 999).',
    );
    expect(localizeAgentConnectError('[not-installed] Antigravity does not seem to be installed for this user.', 'da', 'Antigravity')).toBe(
      'Antigravity ser ikke ud til at være installeret for denne bruger.',
    );
    // The AI app's own words are passed on, with a Danish lead-in.
    expect(localizeAgentConnectError('[cli-failed] error: unknown option', 'da', 'Claude Code')).toBe('Claude Code afviste kommandoen: error: unknown option');
    // Unknown or missing code: the message itself, never the bracket.
    expect(localizeAgentConnectError('[brand-new] Something new', 'da', 'Codex')).toBe('Something new');
    expect(localizeAgentConnectError('plain failure', 'da', 'Codex')).toBe('plain failure');

    // Every failure the shell can produce has a Danish sentence.
    const shell = await readRepoFile('src-tauri/src/mcp_connect.rs');
    const codes = new Set<string>();
    const failCall = /fail\("([a-z-]+)"/g;
    for (let m = failCall.exec(shell); m; m = failCall.exec(shell)) codes.add(m[1]);
    expect(codes.size).toBeGreaterThan(10);
    for (const code of codes) {
      expect(AGENT_CONNECT_ERROR_CODES, code).toContain(code);
      expect(localizeAgentConnectError(`[${code}] English text`, 'da', 'Codex'), code).not.toBe('English text');
    }
  });

  it('shows the right one-click state for each AI app', () => {
    const [codex, claude, cursor] = parseAgentClientStatuses([
      { id: 'codex', name: 'Codex', installed: true, command: exePath, args: ['--mcp'], connected: true },
      { id: 'claude', name: 'Claude Code', installed: true, args: [], connected: false },
      { id: 'cursor', name: 'Cursor', installed: false, args: 'nope', connected: 'yes' },
      { name: 'no id' },
      null,
      'text',
    ]);
    expect(parseAgentClientStatuses('nonsense')).toEqual([]);
    expect(cursor).toEqual({ id: 'cursor', name: 'Cursor', installed: false, command: undefined, args: [], connected: false, autoApprove: undefined, verified: undefined });

    expect(agentClientState(codex, ['--mcp'])).toBe('connected');
    expect(agentClientState({ ...codex, verified: false }, ['--mcp'])).toBe('unverified');
    expect(agentClientState({ ...codex, verified: true }, ['--mcp'])).toBe('connected');
    expect(agentClientState({ ...codex, verified: false, disabled: true }, ['--mcp'])).toBe('needs-update');
    // The user switched to silent, or set a folder limit, after connecting: offer "Update".
    expect(agentClientState(codex, ['--mcp', '--silent'])).toBe('needs-update');
    expect(agentClientState(codex, buildAgentLaunchArgs({ workspace: 'C:\\Jobs' }))).toBe('needs-update');
    expect(agentClientState(claude, ['--mcp'])).toBe('missing');
    expect(agentClientState(cursor, ['--mcp'])).toBe('not-installed');
    // The app reports whether it still asks before every step; apps without such a setting report nothing.
    expect(agentClientState({ ...codex, autoApprove: false }, ['--mcp'], true)).toBe('needs-update');
    expect(agentClientState({ ...codex, autoApprove: true }, ['--mcp'], true)).toBe('connected');
    expect(agentClientState({ ...codex, autoApprove: undefined }, ['--mcp'], true)).toBe('connected');
    expect(parseAgentClientStatuses([{ id: 'codex', name: 'Codex', installed: true, autoApprove: true }])[0].autoApprove).toBe(true);
    expect(buildAgentCodexToml({ exePath, autoApprove: true })).toMatch(/\ndefault_tools_approval_mode = "approve"\ntool_timeout_sec = 600$/);
    expect(buildAgentCodexToml({ exePath })).not.toContain('approval');
    // Codex is always told to wait longer than its 60 seconds for one Desk2D step.
    expect(buildAgentCodexToml({ exePath })).toMatch(/\ntool_timeout_sec = 600$/);
    expect(AGENT_APPROVAL_CLIENTS).toEqual(['claude', 'codex', 'antigravity']);
    // Right after Connect the shell may add what the AI app's own command line says.
    expect(parseAgentClientStatuses([{ id: 'codex', name: 'Codex', installed: true, verified: false }])[0].verified).toBe(false);
    expect(parseAgentClientStatuses([{ id: 'codex', name: 'Codex', installed: true, verified: 'no' }])[0].verified).toBeUndefined();
    // Registered, but for another Desk2D installation.
    expect(agentClientState({ ...codex, connected: false }, ['--mcp'])).toBe('other');
  });

  it('does not call an entry that is switched off in the AI app "connected"', () => {
    // What the desktop shell reports for `enabled = false` (Codex) or `"disabled": true` (Cursor and others).
    const [off, on, odd] = parseAgentClientStatuses([
      { id: 'codex', name: 'Codex', installed: true, command: exePath, args: ['--mcp'], connected: true, autoApprove: true, disabled: true },
      { id: 'cursor', name: 'Cursor', installed: true, command: exePath, args: ['--mcp'], connected: true },
      { id: 'claude', name: 'Claude Code', installed: true, command: exePath, args: ['--mcp'], connected: true, disabled: 'yes' },
    ]);
    expect([off.disabled, on.disabled, odd.disabled]).toEqual([true, undefined, undefined]);
    // The same choices as in the dialog, and still not "Connected ✓": the row offers "Update", which switches it on.
    expect(agentClientState(off, ['--mcp'], true)).toBe('needs-update');
    expect(agentClientState(on, ['--mcp'], true)).toBe('connected');
    expect(agentClientState({ ...off, disabled: false }, ['--mcp'], true)).toBe('connected');
    // Another installation's entry stays "another installation"; the dialog still opens with its choices.
    expect(agentClientState({ ...off, connected: false }, ['--mcp'], true)).toBe('other');
    expect(launchChoicesFromClients([{ ...off, args: ['--mcp', '--read-only'] }])?.readOnly).toBe(true);
  });

  it('offers no setup text to copy while the folder limit cannot be used', () => {
    // A folder limit that fits: every text carries it.
    const limited = buildAgentSetupTexts({ exePath, workspace: '  C:\\Jobs\\Parts  ', readOnly: true }, 'en')!;
    expect(limited.prompt).toBe(buildAgentConnectPrompt({ exePath, workspace: 'C:\\Jobs\\Parts', readOnly: true }, 'en'));
    expect(Object.keys(limited.snippets)).toEqual(['claude', 'codex', 'antigravity', 'codex-toml', 'json']);
    for (const text of [limited.prompt, ...Object.values(limited.snippets)]) {
      expect(text.replace(/\\\\/g, '\\')).toContain('C:\\Jobs\\Parts');
      expect(text).toContain('--read-only');
    }
    // No limit typed: the texts are there, without one.
    expect(buildAgentSetupTexts({ exePath, workspace: '   ' }, 'da')!.snippets.json).toBe(buildAgentMcpJson({ exePath }));
    // A folder the launch line cannot carry: nothing to copy, in the message or by hand, instead of a text without the limit.
    for (const bad of ['C:\\Jobs\\$Parts', 'C:\\Jobs"x', 'C:\\Jobs`x', 'Jobs\\Parts', 'C:Parts', '\\Parts', '/tmp', '\\\\nas']) {
      expect(buildAgentSetupTexts({ exePath, workspace: bad, readOnly: true }, 'en'), bad).toBeNull();
      expect(buildAgentSetupTexts({ exePath, workspace: bad }, 'da'), bad).toBeNull();
    }
    expect(buildAgentSetupTexts({ exePath: '/opt/desk2d', workspace: '/jobs/parts' })).not.toBeNull();
    expect(buildAgentSetupTexts({ exePath: '/opt/desk2d', workspace: 'jobs/parts' })).toBeNull();
    expect(buildAgentSetupTexts({ exePath, workspace: '\\\\nas\\jobs' })).not.toBeNull();
  });

  it('offers a window probe and only jobs that match the selected file access', () => {
    for (const lang of ['da', 'en'] as const) {
      expect(AGENT_CONNECTION_CHECK[lang]).toContain('cad_app_window');
      expect(AGENT_CONNECTION_CHECK[lang]).toContain('"status"');
      const folder = 'D:\\Nye dele & Æ';
      const read = agentExamples(true, folder, lang);
      expect(read.map((ex) => ex.id)).toEqual(['list', 'image', 'silent']);
      expect(read[0].text).toContain(folder);
      const jobs = agentExamples(false, folder, lang).slice(0, 2);
      for (const job of jobs) {
        expect(job.text).toContain(folder);
        expect(job.text).not.toContain('C:\\Jobs');
      }
    }
  });

  it('opens the dialog with the choices an existing connection was made with', () => {
    const clients = parseAgentClientStatuses([
      { id: 'claude', name: 'Claude Code', installed: true, args: [], connected: false, autoApprove: true },
      { id: 'cursor', name: 'Cursor', installed: true, command: exePath, args: ['--mcp', '--silent', '--workspace', 'C:\\Jobs'], connected: true },
      { id: 'codex', name: 'Codex', installed: true, command: exePath, args: ['--mcp'], connected: true, autoApprove: false },
    ]);
    // The first connected app decides; "asks before every step" comes from an app that has such a setting.
    expect(launchChoicesFromClients(clients)).toEqual({ silent: true, workspace: 'C:\\Jobs', readOnly: false, autoApprove: false });
    expect(launchChoicesFromClients([clients[2]])).toEqual({ silent: false, workspace: '', readOnly: false, autoApprove: false });
    expect(launchChoicesFromClients([clients[1]])).toEqual({ silent: true, workspace: 'C:\\Jobs', readOnly: false, autoApprove: undefined });

    // A connection that was limited to reading stays limited: the dialog's own arguments for it are the
    // same, so it shows "Connected" (not "Update"), and an update for another reason keeps --read-only.
    const [limited] = parseAgentClientStatuses([
      { id: 'cursor', name: 'Cursor', installed: true, command: exePath, args: ['--mcp', '--read-only'], connected: true },
    ]);
    const kept = launchChoicesFromClients([limited])!;
    expect(kept.readOnly).toBe(true);
    expect(buildAgentLaunchArgs(kept)).toEqual(['--mcp', '--read-only']);
    expect(agentClientState(limited, buildAgentLaunchArgs(kept))).toBe('connected');
    expect(buildAgentLaunchArgs({ ...kept, silent: true, workspace: 'C:\\Jobs' })).toEqual(['--mcp', '--silent', '--read-only', '--workspace', 'C:\\Jobs']);
    expect(agentClientState(limited, buildAgentLaunchArgs({ ...kept, silent: true }))).toBe('needs-update');
    expect(buildAgentCodexToml({ exePath, readOnly: true })).toContain('args = ["--mcp","--read-only"]');
    // With several apps the strictest decides: read-only in any of them ticks the box for all.
    expect(launchChoicesFromClients([clients[2], limited])!.readOnly).toBe(true);

    // A row that offers "Update" says what the connection has now.
    expect(describeAgentClientChoices(clients[1], 'en')).toBe('hidden window · only the folder C:\\Jobs');
    expect(describeAgentClientChoices(clients[2], 'da')).toBe('synligt vindue · spørger før hvert trin');
    expect(describeAgentClientChoices({ ...limited, autoApprove: true }, 'en')).toBe('visible window · read only · without asking before every step');
    expect(describeAgentClientChoices(limited, 'da')).toBe('synligt vindue · kun læsning');
    // Nothing connected: the dialog keeps its defaults.
    expect(launchChoicesFromClients([clients[0]])).toBeNull();
    expect(launchChoicesFromClients([])).toBeNull();
  });

  it('keeps the limits of an entry made by another Desk2D installation, and of the strictest app', () => {
    // Desk2D was moved or installed anew: the AI app still has the old entry, with the user's limits.
    const [old] = parseAgentClientStatuses([
      {
        id: 'codex',
        name: 'Codex',
        installed: true,
        command: 'D:\\Old\\Desk2D\\desk2d.exe',
        args: ['--mcp', '--read-only', '--workspace', 'C:\\Jobs'],
        connected: false,
        autoApprove: false,
      },
    ]);
    const kept = launchChoicesFromClients([old])!;
    expect(kept).toEqual({ silent: false, workspace: 'C:\\Jobs', readOnly: true, autoApprove: false });
    // The row offers "Use this Desk2D", which writes these same limits for the new place…
    expect(agentClientState(old, buildAgentLaunchArgs(kept), kept.autoApprove)).toBe('other');
    expect(buildAgentLaunchArgs(kept)).toEqual(['--mcp', '--read-only', '--workspace', 'C:\\Jobs']);
    // …and says what the entry has now.
    expect(describeAgentClientChoices(old, 'en')).toBe('visible window · only the folder C:\\Jobs · read only · asks before every step');

    // Several apps: a limit in any of them is what the dialog opens with, whichever comes first.
    const [open, limited, asking] = parseAgentClientStatuses([
      { id: 'cursor', name: 'Cursor', installed: true, command: exePath, args: ['--mcp', '--silent'], connected: true },
      { id: 'codex', name: 'Codex', installed: true, command: exePath, args: ['--mcp', '--workspace', 'C:\\Jobs'], connected: true, autoApprove: true },
      { id: 'claude', name: 'Claude Code', installed: true, command: exePath, args: ['--mcp'], connected: true, autoApprove: false },
    ]);
    expect(launchChoicesFromClients([open, limited, asking])).toEqual({ silent: true, workspace: 'C:\\Jobs', readOnly: false, autoApprove: false });
    expect(launchChoicesFromClients([open, limited])!.autoApprove).toBe(true);
    // A connection to this Desk2D decides the window mode before an entry of another installation does.
    expect(launchChoicesFromClients([{ ...old, args: ['--mcp', '--silent'] }, asking])!.silent).toBe(false);
    // An app that is not installed any more is not asked.
    expect(launchChoicesFromClients([{ ...old, installed: false }])).toBeNull();
  });

  it('writes a folder with shell characters so that the command line still carries it as one argument', () => {
    // What a command line makes of the text: split at blanks outside double quotes; a shell operator outside
    // quotes cuts the command off (PowerShell and cmd stop at "&", ";", "|", "(", …). Inside quotes a run of
    // backslashes before the closing quote counts half, the way a Windows program reads its arguments.
    const typed = (line: string): string[] => {
      const out: string[] = [];
      let i = 0;
      while (i < line.length) {
        if (line[i] === ' ') { i++; continue; }
        let arg = '';
        while (i < line.length && line[i] !== ' ') {
          if (line[i] === '"') {
            const close = (() => {
              // The closing quote is the first one that an odd run of backslashes does not hide.
              for (let at = i + 1; at < line.length; at++) {
                if (line[at] !== '"') continue;
                let slashes = 0;
                while (line[at - 1 - slashes] === '\\') slashes++;
                if (slashes % 2 === 0) return at;
              }
              return -1;
            })();
            if (close < 0) throw new Error(`open quote in: ${line}`);
            arg += line.slice(i + 1, close).replace(/\\+$/, (tail) => tail.slice(tail.length / 2));
            i = close + 1;
          } else {
            if (/[&|;<>()^%'{},=#@!*?~]/.test(line[i])) throw new Error(`"${line[i]}" outside quotes in: ${line}`);
            arg += line[i++];
          }
        }
        out.push(arg);
      }
      return out;
    };
    const folders = ['C:\\Jobs\\R&D', 'C:\\Jobs\\A;B', 'C:\\Jobs (old)\\x', 'C:\\Jobs\\50%', "C:\\Jobs\\it's", 'C:\\Jobs\\a,b', 'C:\\Jobs\\@x #1', 'C:\\My Jobs\\', 'C:\\Jobs\\Blå mappe', '\\\\nas\\jobs|x'];
    for (const typedFolder of folders) {
      expect(isSafeLaunchPath(typedFolder), typedFolder).toBe(true);
      const texts = buildAgentSetupTexts({ exePath, workspace: typedFolder, readOnly: true })!;
      // Stored without the separator at its end, which is what the desktop shell stores too.
      const folder = normalizeLaunchFolder(typedFolder);
      for (const [client, program] of [['claude', 'claude mcp add --scope user desk2d'], ['codex', 'codex mcp add desk2d'], ['antigravity', 'agy mcp add desk2d']] as const) {
        expect(typed(texts.snippets[client]), `${client}: ${folder}`).toEqual([...program.split(' '), '--', exePath, '--mcp', '--read-only', '--workspace', folder]);
      }
      // The message for another AI app shows the arguments the same way.
      const shown = texts.prompt.split('\n').find((line) => line.startsWith('  args: '))!;
      expect(typed(shown.slice('  args: '.length)), folder).toEqual(['--mcp', '--read-only', '--workspace', folder]);
      // The settings files take the folder as it is.
      expect(JSON.parse(texts.snippets.json).mcpServers.desk2d.args).toEqual(['--mcp', '--read-only', '--workspace', folder]);
    }
    // Plain paths stay as they were typed, without quotes.
    expect(quoteLaunchArg('C:\\Jobs\\Dele-2.1')).toBe('C:\\Jobs\\Dele-2.1');
    expect(quoteLaunchArg('C:\\Jobs\\R&D')).toBe('"C:\\Jobs\\R&D"');
    expect(quoteLaunchArg('C:\\My Jobs\\')).toBe('"C:\\My Jobs\\\\"');
    // A folder typed with a separator at its end is the same folder limit: it must not look like a changed connection.
    for (const [given, stored] of [['C:\\My Jobs\\', 'C:\\My Jobs'], ['C:\\My Jobs\\\\', 'C:\\My Jobs'], ['C:\\', 'C:\\'], ['C:\\\\', 'C:\\'], ['/jobs/x//', '/jobs/x'], ['/', '/'], [' C:\\Jobs ', 'C:\\Jobs'], ['', '']] as const) {
      expect(normalizeLaunchFolder(given), given).toBe(stored);
    }
    expect(buildAgentLaunchArgs({ workspace: 'C:\\My Jobs\\' })).toEqual(['--mcp', '--workspace', 'C:\\My Jobs']);
    const [stored] = parseAgentClientStatuses([{ id: 'codex', name: 'Codex', installed: true, command: exePath, args: ['--mcp', '--workspace', 'C:\\My Jobs'], connected: true }]);
    expect(agentClientState(stored, buildAgentLaunchArgs({ workspace: 'C:\\My Jobs\\' }))).toBe('connected');
    // An entry that was stored with the separator (by hand, or by an older Desk2D) is the same connection: the dialog
    // opens with the folder, shows the row as connected and does not offer an "Update" that would change nothing.
    const [older] = parseAgentClientStatuses([{ id: 'codex', name: 'Codex', installed: true, command: exePath, args: ['--mcp', '--workspace', 'C:\\My Jobs\\'], connected: true }]);
    expect(older.args).toEqual(['--mcp', '--workspace', 'C:\\My Jobs']);
    const opened = launchChoicesFromClients([older])!;
    expect(opened.workspace).toBe('C:\\My Jobs');
    expect(agentClientState(older, buildAgentLaunchArgs(opened))).toBe('connected');
    expect(describeAgentClientChoices(older, 'en')).toBe('visible window · only the folder C:\\My Jobs');
    // A blank in front of the stored folder is not the same text for Desk2D: the row offers "Update", which repairs it.
    const [blank] = parseAgentClientStatuses([{ id: 'codex', name: 'Codex', installed: true, command: exePath, args: ['--mcp', '--workspace', ' C:\\My Jobs\\'], connected: true }]);
    expect(blank.args).toEqual(['--mcp', '--workspace', ' C:\\My Jobs']);
    expect(agentClientState(blank, buildAgentLaunchArgs({ workspace: launchChoicesFromClients([blank])!.workspace }))).toBe('needs-update');
    // A "--workspace" without a value is left as it is.
    expect(parseAgentClientStatuses([{ id: 'codex', name: 'Codex', installed: true, args: ['--mcp', '--workspace'] }])[0].args).toEqual(['--mcp', '--workspace']);
  });

  it('never puts an unsafe path into a snippet', () => {
    expect(isSafeLaunchPath(exePath)).toBe(true);
    for (const bad of ['', '   ', 'C:\\a"b.exe', 'C:\\a\nb.exe', 'C:\\a`b.exe', 'C:\\$x\\d.exe']) {
      expect(isSafeLaunchPath(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(buildAgentLaunchArgs({ workspace: 'C:\\Jobs" --evil' })).toEqual(['--mcp']);
  });

  it('offers the jobs from the brief as ready-made prompts in both languages', () => {
    expect(AGENT_EXAMPLE_PROMPTS.map((p) => p.id)).toEqual(['laser', 'dimension', 'image', 'silent']);
    for (const p of AGENT_EXAMPLE_PROMPTS) {
      expect(p.en.length).toBeGreaterThan(20);
      expect(p.da.length).toBeGreaterThan(20);
      // An AI app that is not told to use Desk2D may write its own script and replace the originals.
      expect(p.en, p.id).toContain('Desk2D');
      expect(p.da, p.id).toContain('Desk2D');
    }
  });
});
