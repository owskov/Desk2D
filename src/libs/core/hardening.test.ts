import { describe, expect, it, beforeEach } from 'vitest';
import {
  buildLocalDiagnosticReport,
  clearDiagnosticEvents,
  getDiagnosticEvents,
  installGlobalDiagnosticHandlers,
  MAX_DIAGNOSTIC_EVENTS,
  recordDiagnosticEvent,
  sanitizeDiagnosticText,
} from './diagnostics';
import {
  clearDocumentSceneIndexCache,
  computeLayerVisSignature,
  getDocumentSceneIndexCacheSize,
  getOrCreateDocumentSceneIndex,
  SCENE_INDEX_LRU_LEAF_BUDGET,
  type DocumentSceneIndex,
  pruneDocumentSceneIndexCache,
  SCENE_INDEX_LRU_MAX,
} from './spatialIndex';
import { documentBBox, getDocumentSceneIndex, pickBestEntity } from './entityOps';
import { isBBoxValid } from '@geom/index';
import { createBlankDocument, type CadDocument, type LineEntity, type TextEntity } from './types';
import { parseDxf } from '../dxf/index';
import { convertLibreDwgPtrToCadDocument, dwgDatabaseToCadDocument } from '../dwg/reader';
import { formatLispValue, runAutoLisp } from '../scripting/index';
import {
  repairDimensionVertexRefs,
  syncAssociativeDimensions,
  syncAssociativeHatches,
} from '../parametric/associative';

const baseProps = {
  layer: '0',
  color: 'BYLAYER',
  linetype: 'BYLAYER' as const,
  lineweight: -1,
  ltscale: 1,
};

function makeSimpleDoc(xEnd = 100): CadDocument {
  const doc = createBlankDocument();
  const line: LineEntity = {
    ...baseProps,
    id: `l-${xEnd}`,
    type: 'line',
    p1: { x: 0, y: 0 },
    p2: { x: xEnd, y: 0 },
  };
  return { ...doc, entities: [line] };
}

describe('Local diagnostics & privacy scrubbing', () => {
  beforeEach(() => {
    clearDiagnosticEvents();
  });

  it('scrubs full Windows, JSON-escaped, Unix, UNC, spaced subdirs, /mnt paths, file:/// URLs, filenames, and preserves bare-path error reasons', () => {
    const winPath = ['C:', 'Users', 'sampleuser', 'Clients', 'AcmeCorp', 'plan.dwg'].join('\\');
    const winSpaced = ['C:', 'Users', 'sampleuser', 'My Documents', 'Acme Corp', 'spaced-plan.dwg'].join('\\');
    const winEscaped = ['C:', 'Users', 'sampleuser', 'Projects', 'plan.dwg'].join('\\\\');
    const winFwd = ['C:', 'Users', 'sampleuser', 'Projects', 'plan.dwg'].join('/');
    const drivePath = ['E:', 'ClientWork', 'secret-project', 'floor.dwg'].join('\\');
    const fileUrl = `file:///${['E:', 'ClientWork', 'secret-project', 'floor.dwg'].join('/')}`;
    const unixPath = ['', 'home', 'sampleuser', 'cad', 'part.dxf'].join('/');
    const unixMntPath = ['', 'mnt', 'ClientMount', 'Drawings', 'mount-floor.dwg'].join('/');
    const macPath = ['', 'Users', 'sampleuser', 'Desktop', 'part.dxf'].join('/');
    const uncPath = '\\\\fileserver01\\sharedcad\\floor.dwg';
    const dwgErr = 'Failed to decode DWG "Client Floor Plan.dwg": bad header\n  at parseDwg (client-plan.dwg:1)';
    const input = `Failed opening ${winPath}, ${winSpaced}, ${winEscaped}, ${winFwd}, ${drivePath}, ${fileUrl}, ${unixPath}, ${unixMntPath}, ${macPath}, ${uncPath} (${dwgErr}) via http://127.0.0.1:42741/__open_file?token=abcdef0123456789 Bearer testtoken12345678`;

    const cleaned = sanitizeDiagnosticText(input);
    for (const forbidden of [
      'sampleuser',
      'AcmeCorp',
      'Acme Corp',
      'My Documents',
      'ClientWork',
      'ClientMount',
      'Drawings',
      'secret-project',
      'fileserver01',
      'plan.dwg',
      'spaced-plan.dwg',
      'mount-floor.dwg',
      'floor.dwg',
      'part.dxf',
      'Client Floor Plan.dwg',
      'client-plan.dwg',
      'abcdef0123456789',
      'testtoken12345678',
    ]) {
      expect(cleaned).not.toContain(forbidden);
    }
    expect(cleaned).toContain('<USER_DIR>');
    expect(cleaned).toContain('<LOCAL_PATH>');
    expect(cleaned).toContain('<UNC_SHARE>');
    expect(cleaned).toContain('<DRAWING_FILE>');
    expect(cleaned).toContain('<REDACTED>');

    // Bare user home paths MUST NOT swallow the trailing diagnostic error message
    const bareWin = sanitizeDiagnosticText(`Home dir ${['C:', 'Users', 'alice'].join('\\')} is not writable: EACCES`);
    expect(bareWin).toBe('Home dir <USER_DIR> is not writable: EACCES');
    const bareUnix = sanitizeDiagnosticText(`Error in ${['', 'home', 'alice'].join('/')} when parsing header`);
    expect(bareUnix).toBe('Error in <USER_DIR> when parsing header');

    // Spaced final CAD filename under Windows path must not leak middle words (Sol R4 P2-4)
    const spacedFinal = sanitizeDiagnosticText(
      `Unable to read ${['C:', 'Users', 'fixture', 'Drawings', 'Example Private Drawing.dwg'].join('\\')}`,
    );
    expect(spacedFinal).toBe('Unable to read <USER_DIR>');

    // Parenthesized error suffix with `/` must stay intact after spaced subdir path (Gemini R4 P2-1)
    const parenSuffix = sanitizeDiagnosticText(
      `Error in ${['C:', 'Users', 'alice', 'My Documents', 'Acme Corp', 'plan.dwg'].join('\\')} (status ok/warn)`,
    );
    expect(parenSuffix).toBe('Error in <USER_DIR> (status ok/warn)');

    // Parenthesized customer tag inside CAD filename must be fully scrubbed (Sol R5 P1-1)
    const parenFile = sanitizeDiagnosticText(
      `Failed opening ${['C:', 'Users', 'alice', 'Drawings', 'Drawing (Sample Customer).dwg'].join('\\')} (status ok/warn)`,
    );
    expect(parenFile).toBe('Failed opening <USER_DIR> (status ok/warn)');
    expect(sanitizeDiagnosticText('Corrupt Drawing (Sample Customer).dwg in import')).toBe(
      'Corrupt <DRAWING_FILE> in import',
    );

    // Spaced Windows username, parenthesized intermediate folder, and standalone multi-word CAD filenames (R6)
    const spacedUser = sanitizeDiagnosticText(
      `${['C:', 'Users', 'Ole Smith', 'Dropbox', 'Client Work', 'Drawing (Sample Customer).dwg'].join('\\')} (status warn)`,
    );
    expect(spacedUser).toBe('<USER_DIR> (status warn)');

    const parenDir = sanitizeDiagnosticText(
      `at ${['E:', 'Projects', 'Site Plan (Rev 2)', 'Floor (A).dxf'].join('\\')} line 3`,
    );
    expect(parenDir).toBe('at <LOCAL_PATH> line 3');

    expect(sanitizeDiagnosticText('Sample Customer Floor Plan (Rev 2).dwg (status ok/warn)')).toBe(
      '<DRAWING_FILE> (status ok/warn)',
    );
    expect(sanitizeDiagnosticText('Acme Tower Rev 3.dwg broken')).toBe('<DRAWING_FILE> broken');

    // Standalone non-home Unix mount path independently maps to <LOCAL_PATH>
    const standaloneMnt = sanitizeDiagnosticText(
      `Failed opening ${['', 'mnt', 'ClientMount', 'Drawings', 'Example Floor Plan.dwg'].join('/')}`,
    );
    expect(standaloneMnt).toBe('Failed opening <LOCAL_PATH>');

    // R7 regressions: JSON-escaped Windows drive path (before UNC), spaced UNC share, multi-word/multi-paren filenames, and ReDoS guard
    const jsonEscapedDrive = sanitizeDiagnosticText(
      `at ${['E:', 'Projects', 'Site Plan (Rev 2)', 'Floor (A).dxf'].join('\\\\')} line 3`,
    );
    expect(jsonEscapedDrive).toBe('at <LOCAL_PATH> line 3');

    const spacedUnc = sanitizeDiagnosticText(
      `\\\\fileserver\\Shared Work\\Client (2026)\\Floor Plan (Rev 2).dwg`,
    );
    expect(spacedUnc).toBe('<UNC_SHARE>');

    expect(sanitizeDiagnosticText('Example University of Architecture Floor Plan.dwg')).toBe('<DRAWING_FILE>');
    expect(sanitizeDiagnosticText('Sample Customer (East Wing) (Rev 2).dwg')).toBe('<DRAWING_FILE>');
    expect(sanitizeDiagnosticText('Crash opening Acme Corp (North Wing) Plan.dwg')).toBe(
      'Crash opening <DRAWING_FILE>',
    );
    expect(sanitizeDiagnosticText('Example Customer Inc. Campus (Rev 2).dwg')).toBe('<DRAWING_FILE>');
    expect(sanitizeDiagnosticText('Example Design, Inc. Floor Plan.dwg')).toBe('<DRAWING_FILE>');
    expect(sanitizeDiagnosticText('Crash opening Example Design, Inc. Floor Plan.dwg')).toBe(
      'Crash opening <DRAWING_FILE>',
    );
    expect(sanitizeDiagnosticText('Smith & Jones, LLC (East Wing) Plan (Rev 2).dwg')).toBe('<DRAWING_FILE>');

    // R9 regressions: comma-bearing parent directories in Windows, Unix, /mnt, and UNC paths (Sol R9 P1-2)
    expect(
      sanitizeDiagnosticText(
        `${['C:', 'Users', 'alice', 'Example Design, Inc', 'Floor Plan (Rev 2).dwg'].join('\\')} (status ok/warn)`,
      ),
    ).toBe('<USER_DIR> (status ok/warn)');
    expect(
      sanitizeDiagnosticText(
        `at ${['E:', 'Projects', 'Example Design, Inc', 'Floor, A.dxf'].join('\\\\')} line 3`,
      ),
    ).toBe('at <LOCAL_PATH> line 3');
    expect(
      sanitizeDiagnosticText(`${['', 'home', 'alice', 'Example Design, Inc', 'Floor Plan.dwg'].join('/')} (warn)`),
    ).toBe('<USER_DIR> (warn)');
    expect(
      sanitizeDiagnosticText(['', 'mnt', 'Clients', 'Example Design, Inc', 'Floor Plan, Rev 2.dwg'].join('/')),
    ).toBe('<LOCAL_PATH>');
    expect(
      sanitizeDiagnosticText(`\\\\fileserver\\Example Design, Inc\\Client (2026)\\Floor Plan, Rev 2.dwg`),
    ).toBe('<UNC_SHARE>');
    expect(
      sanitizeDiagnosticText(`${['', 'home', 'alice', 'Example Design,', 'Floor Plan.dwg'].join('/')}`),
    ).toBe('<USER_DIR>');

    // Adversarial ReDoS inputs (`=.=.=...`, `,a,a...`, comma-heavy paths) must complete in linear time (< 50 ms)
    const tReDoS = performance.now();
    sanitizeDiagnosticText('=.'.repeat(20_000), 20_000);
    sanitizeDiagnosticText(',a'.repeat(10_000), 20_000);
    sanitizeDiagnosticText(`${['C:', 'Users', ''].join('\\')}${'a, '.repeat(5_000)}`, 20_000);
    expect(performance.now() - tReDoS).toBeLessThan(50);
  });

  it('never leaks drawing payload fields or private filenames when an arbitrary object is thrown', () => {
    const fakeThrownObj = {
      name: 'DrawingError',
      message: `Boom in ${['C:', 'Users', 'alice', 'secret.dwg'].join('\\\\')}`,
      stack: 'DrawingError: Failed opening secret.dwg\n  at importDwg',
      entities: [{ id: 'e1', text: 'CONFIDENTIAL_FLOORPLAN_TEXT' }],
      documentName: 'PRIVATE_CLIENT_BUILDING.dwg',
    };
    const report = buildLocalDiagnosticReport(fakeThrownObj, 'at Canvas');
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('CONFIDENTIAL_FLOORPLAN_TEXT');
    expect(serialized).not.toContain('PRIVATE_CLIENT_BUILDING');
    expect(serialized).not.toContain('alice');
    expect(serialized).not.toContain('secret.dwg');
    expect(report.error?.name).toBe('DrawingError');
    expect(report.error?.message).toContain('<USER_DIR>');
  });

  it('caps in-memory event ring buffer and exports all retained events', () => {
    for (let i = 0; i < MAX_DIAGNOSTIC_EVENTS + 15; i++) {
      recordDiagnosticEvent('info', `event-${i}`);
    }
    const events = getDiagnosticEvents();
    expect(events.length).toBe(MAX_DIAGNOSTIC_EVENTS);
    expect(events[0].message).toBe('event-15');
    expect(events[events.length - 1].message).toBe(`event-${MAX_DIAGNOSTIC_EVENTS + 14}`);

    const report = buildLocalDiagnosticReport(new Error('crash'), 'at App');
    expect(report.schema).toBe('Desk2D-LocalDiagnostics-v1');
    expect(report.recentEvents.length).toBe(MAX_DIAGNOSTIC_EVENTS);
    expect(typeof installGlobalDiagnosticHandlers()).toBe('function');
  });
});

describe('DocumentSceneIndex bounded LRU cache', () => {
  beforeEach(() => {
    clearDocumentSceneIndexCache();
  });

  it('reuses cached BVH across shallow document clones and invalidates on style/layer edits', () => {
    const baseDoc = makeSimpleDoc(50);
    const txt: TextEntity = {
      ...baseProps,
      id: 't1',
      type: 'text',
      position: { x: 0, y: 0 },
      text: 'HELLO',
      height: 10,
      rotation: 0,
      align: 'left',
      styleName: 'Standard',
    };
    const doc: CadDocument = {
      ...baseDoc,
      entities: [...baseDoc.entities, txt],
      textStyles: [{ name: 'Standard', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false }],
    };

    const idx1 = getDocumentSceneIndex(doc);
    const shallowClone: CadDocument = { ...doc, name: 'ShallowRenderClone' };
    expect(getDocumentSceneIndex(shallowClone)).toBe(idx1);
    expect(getDocumentSceneIndexCacheSize()).toBe(1);

    // Changing ONLY dimStyle MUST invalidate cache (Opus P1-1)
    const dimEdited: CadDocument = {
      ...doc,
      dimStyle: { ...doc.dimStyle, textHeight: doc.dimStyle.textHeight * 3 },
    };
    const idxDim = getDocumentSceneIndex(dimEdited);
    expect(idxDim).not.toBe(idx1);

    // Changing ONLY textStyles MUST invalidate cache and recompute text BBox width (Opus P1-1)
    const textStyleEdited: CadDocument = {
      ...doc,
      textStyles: [{ name: 'Standard', fontFamily: 'sans', height: 0, widthFactor: 3, obliqueDeg: 0, bold: false, italic: false }],
    };
    const idxText = getDocumentSceneIndex(textStyleEdited);
    expect(idxText).not.toBe(idx1);
    expect(idxText.topBounds[4 + 2]).toBeGreaterThan(idx1.topBounds[4 + 2] * 2);

    // Changing layer visibility reuses the geometry-based index (visibility is filtered O(1) at query/draw time).
    const hiddenLayerDoc: CadDocument = {
      ...doc,
      layers: doc.layers.map((l) => ({ ...l, visible: false })),
    };
    expect(getDocumentSceneIndex(hiddenLayerDoc)).toBe(idx1);
    expect(isBBoxValid(documentBBox(hiddenLayerDoc))).toBe(false);
    expect(pickBestEntity(hiddenLayerDoc, { x: 5, y: 0 }, 5)).toBeNull();
  });

  it('promotes recently touched entries and bounds cache size to SCENE_INDEX_LRU_MAX', () => {
    const docs = Array.from({ length: SCENE_INDEX_LRU_MAX + 2 }, (_, i) => makeSimpleDoc(i + 1));
    const firstIdx = getDocumentSceneIndex(docs[0]);
    for (let i = 1; i < SCENE_INDEX_LRU_MAX; i++) {
      getDocumentSceneIndex(docs[i]);
    }
    // Re-touch docs[0] to promote it to MRU before overflowing
    expect(getDocumentSceneIndex(docs[0])).toBe(firstIdx);
    getDocumentSceneIndex(docs[SCENE_INDEX_LRU_MAX]);
    getDocumentSceneIndex(docs[SCENE_INDEX_LRU_MAX + 1]);
    expect(getDocumentSceneIndexCacheSize()).toBe(SCENE_INDEX_LRU_MAX);
    // docs[0] must survive eviction because it was promoted!
    expect(getDocumentSceneIndex(docs[0])).toBe(firstIdx);
  });

  it('keeps cached indexes within a leaf budget, so an edit of a huge drawing does not double its index memory', () => {
    const fakeIndex = (leaves: number) => (d: CadDocument, layerVisSig: string): DocumentSceneIndex =>
      ({
        entitiesRef: d.entities,
        entitiesLen: d.entities.length,
        firstEnt: d.entities[0],
        lastEnt: d.entities[d.entities.length - 1],
        blocksRef: d.blocks,
        blockCount: Object.keys(d.blocks).length,
        layerVisSig,
        totalExpandedLeaves: leaves,
      }) as unknown as DocumentSceneIndex;
    const huge = Math.ceil(SCENE_INDEX_LRU_LEAF_BUDGET * 0.6);
    const before = makeSimpleDoc(1);
    const afterEdit: CadDocument = { ...before, entities: [...before.entities] };
    const beforeIdx = getOrCreateDocumentSceneIndex(before, fakeIndex(huge));
    const afterIdx = getOrCreateDocumentSceneIndex(afterEdit, fakeIndex(huge));
    // Two huge indexes exceed the budget: only the newest (the drawing on screen) stays cached.
    expect(getDocumentSceneIndexCacheSize()).toBe(1);
    expect(getOrCreateDocumentSceneIndex(afterEdit, fakeIndex(huge))).toBe(afterIdx);
    expect(getOrCreateDocumentSceneIndex(before, fakeIndex(huge))).not.toBe(beforeIdx); // undo rebuilds
    // A single index larger than the budget is still cached; small ones keep several entries (fast undo).
    clearDocumentSceneIndexCache();
    getOrCreateDocumentSceneIndex(before, fakeIndex(SCENE_INDEX_LRU_LEAF_BUDGET * 2));
    expect(getDocumentSceneIndexCacheSize()).toBe(1);
    clearDocumentSceneIndexCache();
    for (let i = 1; i <= 4; i++) getOrCreateDocumentSceneIndex(makeSimpleDoc(i), fakeIndex(Math.floor(SCENE_INDEX_LRU_LEAF_BUDGET / 5)));
    expect(getDocumentSceneIndexCacheSize()).toBe(4);
  });

  it('prunes indexes of documents that are no longer live (closed drawing tabs) and keeps live ones', () => {
    const open = makeSimpleDoc(10);
    const openPrevUndo: CadDocument = { ...open, entities: open.entities.slice(1) };
    const closed = makeSimpleDoc(20);
    const openIdx = getDocumentSceneIndex(open);
    const undoIdx = getDocumentSceneIndex(openPrevUndo);
    getDocumentSceneIndex(closed);
    expect(getDocumentSceneIndexCacheSize()).toBe(3);
    expect(pruneDocumentSceneIndexCache(new Set([open.entities, openPrevUndo.entities]))).toBe(1);
    expect(getDocumentSceneIndexCacheSize()).toBe(2);
    expect(getDocumentSceneIndex({ ...open, name: 'RenderClone' })).toBe(openIdx);
    expect(getDocumentSceneIndex(openPrevUndo)).toBe(undoIdx);
    expect(pruneDocumentSceneIndexCache(new Set())).toBe(2);
    expect(getDocumentSceneIndexCacheSize()).toBe(0);
  });
});

describe('Associative post-pass fast-exit', () => {
  it('returns exact same document reference with zero work when no associative dimensions/hatches exist', () => {
    const prev = makeSimpleDoc(100);
    const next = makeSimpleDoc(200);
    expect(repairDimensionVertexRefs(prev, next)).toBe(next);
    expect(syncAssociativeDimensions(next)).toBe(next);
    expect(syncAssociativeHatches(next)).toBe(next);
  });
});

describe('Parser & LISP DoS / prototype-pollution hardening', () => {
  it('rejects oversized single or cumulative DXF MINSERT expansion with explicit error', () => {
    const makeMinsert = (cols: number, rows: number) =>
      [
        '0', 'INSERT', '8', '0', '2', 'B1',
        '10', '0', '20', '0',
        '70', String(cols), '71', String(rows), '44', '1', '45', '1',
      ].join('\n');

    const wrapDxf = (entitiesSection: string) =>
      [
        '0', 'SECTION', '2', 'BLOCKS',
        '0', 'BLOCK', '8', '0', '2', 'B1', '10', '0', '20', '0',
        '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '1', '21', '0',
        '0', 'ENDBLK', '0', 'ENDSEC',
        '0', 'SECTION', '2', 'ENTITIES',
        entitiesSection,
        '0', 'ENDSEC', '0', 'EOF',
      ].join('\n');

    // Single adversarial 65535x65535 MINSERT -> explicit error
    expect(() => parseDxf(wrapDxf(makeMinsert(65535, 65535)))).toThrow(/safety budget/i);

    // Three 20,000-instance MINSERTs (60,000 cumulative > 50,000 doc budget) -> explicit error
    const cumulative = [makeMinsert(200, 100), makeMinsert(200, 100), makeMinsert(200, 100)].join('\n');
    expect(() => parseDxf(wrapDxf(cumulative))).toThrow(/safety budget/i);
  });

  it('rejects oversized DXF ACAD_TABLE cell counts and blocks reserved prototype INSERT/ATTRIB names', () => {
    const bigTableDxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'ACAD_TABLE', '8', '0',
      '10', '0', '20', '0',
      '91', '1000', '92', '200',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    expect(() => parseDxf(bigTableDxf)).toThrow(/ACAD_TABLE.*safety budget/i);

    const protoDxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'constructor', '10', '0', '20', '0',
      '0', 'INSERT', '8', '0', '2', '__proto__', '10', '0', '20', '0',
      '0', 'INSERT', '8', '0', '2', 'SAFE_BLK', '10', '0', '20', '0', '66', '1',
      '0', 'ATTRIB', '8', '0', '2', '__proto__', '1', 'polluted',
      '0', 'ATTRIB', '8', '0', '2', 'TAG1', '1', 'OK',
      '0', 'SEQEND',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const doc = parseDxf(protoDxf);
    expect(doc.entities.length).toBe(1);
    const only = doc.entities[0];
    expect(only.type).toBe('insert');
    if (only.type === 'insert') {
      expect(only.blockName).toBe('SAFE_BLK');
      expect(Object.prototype.hasOwnProperty.call(only.attributes ?? {}, '__proto__')).toBe(false);
      expect(only.attributes?.TAG1).toBe('OK');
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('aborts exponential LISP STRCAT, APPEND, VL-STRING-SUBST, DAG print, and output bombs cleanly', () => {
    const doc = createBlankDocument();
    const r1 = runAutoLisp('(setq s "AAAAAAAA") (repeat 25 (setq s (strcat s s)))', doc);
    expect(r1.error).toMatch(/maximum string length/i);

    const r2 = runAutoLisp('(setq lst (list 1 2 3 4)) (repeat 20 (setq lst (append lst lst)))', doc);
    expect(r2.error).toMatch(/maximum list length/i);

    const r3 = runAutoLisp('(setq s "AAAAAAAA") (repeat 25 (setq s (vl-string-subst s "" s)))', doc);
    expect(r3.error).toMatch(/maximum string length/i);

    // DAG shared-sublist formatting bomb (2^25 leaves if expanded naively) must stay bounded & fast
    const t0 = performance.now();
    const r4 = runAutoLisp('(setq x (list 1 1)) (repeat 25 (setq x (list x x))) (prin1 x)', doc);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(r4.output.join('').length).toBeLessThanOrEqual(70_000);

    // Direct formatLispValue DAG check
    let dag: unknown = [1, 2];
    for (let i = 0; i < 30; i++) dag = [dag, dag];
    const formatted = formatLispValue(dag as never, true);
    expect(formatted.length).toBeLessThanOrEqual(70_000);
    expect(formatted).toContain('…');

    // Cumulative output bomb (both large string prints and empty TERPRI line floods)
    const r5 = runAutoLisp('(setq big "A") (repeat 14 (setq big (strcat big big))) (repeat 40 (princ big))', doc);
    expect(r5.error).toMatch(/maximum cumulative size/i);

    const r6 = runAutoLisp('(repeat 12000 (terpri))', doc);
    expect(r6.error).toMatch(/maximum line count/i);

    // Shared memoized comparison budget in SUBST / VL-REMOVE over two distinct 25-deep identical DAGs
    const tCmp = performance.now();
    const r7 = runAutoLisp(
      '(setq a (list 1 1)) (setq b (list 1 1)) (repeat 25 (setq a (list a a)) (setq b (list b b))) (setq lst (list a a a a a)) (length (vl-remove b lst))',
      doc,
    );
    expect(performance.now() - tCmp).toBeLessThan(500);
    expect(r7.error).toBeUndefined();
    expect(r7.lastValue).toBe(0);
  });

  it('aborts oversized binary DWG pointers BEFORE libredwg.convertEx materializes tables/MINSERTs', () => {
    let convertExCalled = false;
    const fakeOversizedTableLibredwg = {
      dwg_get_num_objects: () => 1,
      dwg_get_object: () => ({ id: 1 }),
      dwg_object_get_fixedtype: () => 722, // DWG_TYPE_TABLE
      dwg_object_get_dxfname: () => 'ACAD_TABLE',
      dwg_object_to_entity_tio: () => ({ num_rows: 1000, num_cols: 500 }),
      dwg_dynapi_entity_data: (tio: { num_rows: number; num_cols: number }, field: string) =>
        field === 'num_rows' ? tio.num_rows : tio.num_cols,
      convertEx: () => {
        convertExCalled = true;
        throw new Error('convertEx MUST NOT be invoked for oversized tables');
      },
    };
    expect(() => convertLibreDwgPtrToCadDocument(fakeOversizedTableLibredwg as never, 1, 'bomb.dwg')).toThrow(
      /ERR_DWG_TABLE_BUDGET/i,
    );
    expect(convertExCalled).toBe(false);

    // Length-prefixed layer signatures prevent Xref delimiter collisions (`:` and `|`)
    const docA = createBlankDocument();
    docA.layers = [
      { name: 'XREF|A:1', color: '#fff', visible: true, locked: false, frozen: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
      { name: 'B', color: '#fff', visible: true, locked: false, frozen: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    ];
    const docB = createBlankDocument();
    docB.layers = [
      { name: 'XREF|A', color: '#fff', visible: true, locked: false, frozen: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
      { name: '1|B', color: '#fff', visible: true, locked: false, frozen: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    ];
    expect(computeLayerVisSignature(docA)).not.toBe(computeLayerVisSignature(docB));
  });

  it('enforces DWG MINSERT/ACAD_TABLE budgets, table stride, and reserved block-name blocking', () => {
    const makeDb = (entities: unknown[], blocks: unknown[] = []) =>
      ({
        header: {},
        tables: {
          LAYER: { entries: [] },
          BLOCK_RECORD: { entries: blocks },
        },
        entities,
      }) as never;

    // 1. Cumulative DWG MINSERT overflow across three 20,000-cell inserts (> 50,000)
    const minsertEnt = {
      type: 'INSERT',
      layer: '0',
      name: 'B1',
      insertionPoint: { x: 0, y: 0 },
      columnCount: 200,
      rowCount: 100,
      columnSpacing: 1,
      rowSpacing: 1,
    };
    expect(() => dwgDatabaseToCadDocument(makeDb([minsertEnt, minsertEnt, minsertEnt]), 'minsert.dwg')).toThrow(
      /safety budget/i,
    );

    // 2. Oversized DWG ACAD_TABLE throws explicit safety budget error
    const hugeTable = {
      type: 'ACAD_TABLE',
      layer: '0',
      startPoint: { x: 0, y: 0 },
      rowCount: 500,
      columnCount: 300,
      cells: [],
    };
    expect(() => dwgDatabaseToCadDocument(makeDb([hugeTable]), 'bigtable.dwg')).toThrow(/ACAD_TABLE.*safety budget/i);

    // 3. Valid DWG ACAD_TABLE preserves row*cols cell stride and slices oversized columnWidthArr/rowHeightArr
    const validTable = {
      type: 'ACAD_TABLE',
      layer: '0',
      startPoint: { x: 10, y: 20 },
      rowCount: 2,
      columnCount: 3,
      columnWidthArr: [50, 60, 70, 999, 999],
      rowHeightArr: [15, 25, 999],
      cells: [
        { text: 'R0C0' }, { text: 'R0C1' }, { text: 'R0C2' },
        { text: 'R1C0' }, { text: 'R1C1' }, { text: 'R1C2' },
      ],
    };
    const { doc: tableDoc } = dwgDatabaseToCadDocument(makeDb([validTable]), 'table.dwg');
    expect(tableDoc.entities.length).toBe(1);
    const tbl = tableDoc.entities[0];
    expect(tbl.type).toBe('table');
    if (tbl.type === 'table') {
      expect(tbl.colWidths).toEqual([50, 60, 70]);
      expect(tbl.rowHeights).toEqual([15, 25]);
      expect(tbl.cells).toEqual([
        ['R0C0', 'R0C1', 'R0C2'],
        ['R1C0', 'R1C1', 'R1C2'],
      ]);
    }

    // 4. Reserved prototype names are blocked on DWG BLOCK_RECORD and INSERT entities
    const { doc: protoDoc } = dwgDatabaseToCadDocument(
      makeDb(
        [
          { type: 'INSERT', layer: '0', name: '__proto__', insertionPoint: { x: 0, y: 0 } },
          { type: 'INSERT', layer: '0', name: 'constructor', insertionPoint: { x: 0, y: 0 } },
          { type: 'INSERT', layer: '0', name: 'SAFE_DWG_BLK', insertionPoint: { x: 5, y: 5 } },
        ],
        [
          { name: '__proto__', basePoint: { x: 0, y: 0 }, entities: [] },
          { name: 'prototype', basePoint: { x: 0, y: 0 }, entities: [] },
          { name: 'SAFE_DWG_BLK', basePoint: { x: 0, y: 0 }, entities: [] },
        ],
      ),
      'proto.dwg',
    );
    expect(Object.prototype.hasOwnProperty.call(protoDoc.blocks, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(protoDoc.blocks, 'prototype')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(protoDoc.blocks, 'SAFE_DWG_BLK')).toBe(true);
    expect(protoDoc.entities.length).toBe(1);
    expect(protoDoc.entities[0].type === 'insert' && protoDoc.entities[0].blockName).toBe('SAFE_DWG_BLK');
  });
});
