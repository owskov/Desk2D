/**
 * Independent Canonical `.f2d` Typed State Diff Oracle.
 *
 * ZERO imports from `src/libs/core/analysisOps.ts` or `src/engine/commandRunner.ts`.
 * Normalizes ONLY volatile IDs/timestamps while strictly preserving:
 *   - Exact DRAWORDER array index order
 *   - Persistent document state (`units`, `currentLayer`, `activeSpace`, `dimStyles`, `textStyles`, `groups`)
 *   - Reference remapping (layers, blocks, dimStyles, constraints, groups) + dangling ref detection
 *   - Layer flags (visible, frozen, locked, printable, color, linetype, lineweight)
 *   - Deep block definitions (basePoint + all block entities)
 *   - Paper Space layouts, viewports (including `camera` & `frozenLayers`), and `paperEntities`
 *   - Parametric constraints
 *   - Tolerance-aware numeric comparison (NO pre-rounding boundary false positives!)
 */

export const DEFAULT_TOLERANCES = {
  coords: 1e-6,
  anglesRad: 1e-7,
  areas: 1e-4,
  lineweights: 0,
};

const CANONICAL_TAG = Symbol('desk2d.canonicalF2d');

function cleanNum(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return v;
  return Object.is(v, -0) ? 0 : v;
}

function normalizePt(p) {
  if (!p || typeof p !== 'object') return p;
  return { x: cleanNum(p.x), y: cleanNum(p.y) };
}

function normalizeCamera(cam) {
  if (!cam || typeof cam !== 'object') return null;
  return { x: cleanNum(cam.x), y: cleanNum(cam.y), zoom: cleanNum(cam.zoom) };
}

function normalizeEntity(ent, idMap) {
  const base = {
    type: ent.type,
    layer: ent.layer ?? '0',
    color: ent.color ?? 'BYLAYER',
    linetype: ent.linetype ?? 'BYLAYER',
    lineweight: cleanNum(ent.lineweight ?? -1),
    ltscale: cleanNum(ent.ltscale ?? 1),
    visible: ent.visible !== false,
    groupKey: ent.groupId ? idMap.mapGroup(ent.groupId) : null,
  };

  switch (ent.type) {
    case 'line':
      return { ...base, p1: normalizePt(ent.p1), p2: normalizePt(ent.p2) };
    case 'circle':
      return { ...base, center: normalizePt(ent.center), radius: cleanNum(ent.radius) };
    case 'arc':
      return {
        ...base,
        center: normalizePt(ent.center),
        radius: cleanNum(ent.radius),
        startAngle: cleanNum(ent.startAngle),
        endAngle: cleanNum(ent.endAngle),
        clockwise: Boolean(ent.clockwise),
      };
    case 'polyline':
      return {
        ...base,
        closed: Boolean(ent.closed),
        width: cleanNum(ent.width ?? 0),
        vertices: (ent.vertices || []).map((v) => ({
          x: cleanNum(v.x),
          y: cleanNum(v.y),
          bulge: cleanNum(v.bulge ?? 0),
        })),
      };
    case 'text':
      return {
        ...base,
        text: ent.text ?? '',
        position: normalizePt(ent.position),
        height: cleanNum(ent.height ?? 0),
        rotation: cleanNum(ent.rotation ?? 0),
        align: ent.align ?? 'left',
        bold: Boolean(ent.bold),
        italic: Boolean(ent.italic),
        styleName: ent.styleName ?? null,
        widthFactor: cleanNum(ent.widthFactor ?? 1),
      };
    case 'mtext':
      return {
        ...base,
        text: ent.text ?? '',
        position: normalizePt(ent.position),
        height: cleanNum(ent.height ?? 0),
        width: cleanNum(ent.width ?? 0),
        rotation: cleanNum(ent.rotation ?? 0),
        lineSpacing: cleanNum(ent.lineSpacing ?? 1.2),
        bold: Boolean(ent.bold),
        italic: Boolean(ent.italic),
        styleName: ent.styleName ?? null,
      };
    case 'insert':
      return {
        ...base,
        blockName: ent.blockName ?? '',
        position: normalizePt(ent.position),
        scaleX: cleanNum(ent.scaleX ?? 1),
        scaleY: cleanNum(ent.scaleY ?? 1),
        rotation: cleanNum(ent.rotation ?? 0),
      };
    case 'hatch':
      return {
        ...base,
        pattern: ent.pattern ?? 'SOLID',
        scale: cleanNum(ent.scale ?? 1),
        angle: cleanNum(ent.angle ?? 0),
        loops: (ent.loops || []).map((loop) => loop.map(normalizePt)),
      };
    default: {
      const clone = {};
      for (const [k, v] of Object.entries(ent)) {
        if (k === 'id' || k === 'groupId' || k === 'createdAt' || k === 'modifiedAt') continue;
        clone[k] = typeof v === 'number' ? cleanNum(v) : v;
      }
      return { ...base, ...clone };
    }
  }
}

export function canonicalizeF2d(rawJsonOrObj, { excludeFiducials = true } = {}) {
  if (rawJsonOrObj && rawJsonOrObj[CANONICAL_TAG] === true) {
    return rawJsonOrObj;
  }
  const parsed = typeof rawJsonOrObj === 'string' ? JSON.parse(rawJsonOrObj) : rawJsonOrObj;
  const doc = parsed?.document ?? parsed;
  if (!doc || typeof doc !== 'object') {
    throw new Error('Invalid .f2d payload: missing document object');
  }

  const entityIdToOrdinal = new Map();
  const groupIdToOrdinal = new Map();
  let groupSeq = 0;

  const rawEntities = (doc.entities || []).filter((e) =>
    excludeFiducials ? String(e.layer || '').toUpperCase() !== 'TEST_FIDUCIALS' : true,
  );
  rawEntities.forEach((e, idx) => {
    if (e.id) entityIdToOrdinal.set(e.id, `E#${idx}`);
  });

  const idMap = {
    mapEntity: (id) => entityIdToOrdinal.get(id) ?? `DANGLING:${id}`,
    mapGroup: (gid) => {
      if (!groupIdToOrdinal.has(gid)) groupIdToOrdinal.set(gid, `G#${groupSeq++}`);
      return groupIdToOrdinal.get(gid);
    },
  };

  const layerNames = new Set();
  const layers = (doc.layers || [])
    .filter((l) => (excludeFiducials ? String(l.name || '').toUpperCase() !== 'TEST_FIDUCIALS' : true))
    .map((l) => {
      layerNames.add(String(l.name));
      return {
        name: String(l.name),
        color: l.color,
        linetype: l.linetype ?? 'CONTINUOUS',
        lineweight: cleanNum(l.lineweight ?? 0.25),
        visible: l.visible !== false,
        frozen: Boolean(l.frozen),
        locked: Boolean(l.locked),
        printable: l.printable !== false,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const blockNames = new Set(Object.keys(doc.blocks || {}));
  const blocks = {};
  for (const bk of Array.from(blockNames).sort()) {
    const b = doc.blocks[bk];
    blocks[bk] = {
      name: b.name ?? bk,
      basePoint: normalizePt(b.basePoint ?? { x: 0, y: 0 }),
      entities: (b.entities || []).map((e) => normalizeEntity(e, idMap)),
    };
  }

  const danglingRefs = [];
  const entities = rawEntities.map((e, idx) => {
    if (e.layer && !layerNames.has(String(e.layer))) {
      danglingRefs.push({ index: idx, kind: 'layer', ref: e.layer });
    }
    if (e.type === 'insert' && e.blockName && !blockNames.has(String(e.blockName))) {
      danglingRefs.push({ index: idx, kind: 'block', ref: e.blockName });
    }
    return normalizeEntity(e, idMap);
  });

  // Remap groups in deterministic order based on mapped group keys
  const groups = {};
  for (const [gid, gVal] of Object.entries(doc.groups || {})) {
    const mapped = idMap.mapGroup(gid);
    groups[mapped] = { name: gVal?.name ?? '' };
  }

  const dimStyles = (doc.dimStyles || [])
    .map((ds) => ({
      name: ds.name,
      textHeight: cleanNum(ds.textHeight),
      precision: ds.precision,
      arrowSize: cleanNum(ds.arrowSize ?? 0),
      unitSuffix: ds.unitSuffix ?? '',
    }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));

  const textStyles = (doc.textStyles || [])
    .map((ts) => ({
      name: ts.name,
      fontFamily: ts.fontFamily,
      height: cleanNum(ts.height ?? 0),
      widthFactor: cleanNum(ts.widthFactor ?? 1),
      obliqueDeg: cleanNum(ts.obliqueDeg ?? 0),
      bold: Boolean(ts.bold),
      italic: Boolean(ts.italic),
    }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));

  const layouts = (doc.layouts || []).map((l) => ({
    name: l.name,
    paperSize: l.paperSize ?? 'A3',
    orientation: l.orientation ?? 'landscape',
    viewports: (l.viewports || []).map((vp) => ({
      x: cleanNum(vp.x),
      y: cleanNum(vp.y),
      width: cleanNum(vp.width),
      height: cleanNum(vp.height),
      scale: cleanNum(vp.scale ?? 1),
      camera: normalizeCamera(vp.camera),
      locked: Boolean(vp.locked),
      frozenLayers: Array.isArray(vp.frozenLayers) ? [...vp.frozenLayers].sort() : [],
    })),
    paperEntities: (l.paperEntities || []).map((e) => normalizeEntity(e, idMap)),
  }));

  const constraints = (doc.constraints || []).map((c) => ({
    category: c.category ?? null,
    kind: c.kind ?? c.type ?? null,
    refs: (c.entityIds || (c.entityId ? [c.entityId] : [])).map((id) => idMap.mapEntity(id)),
    pointIndices: Array.isArray(c.pointIndices) ? c.pointIndices.map((idx) => Number(idx)) : null,
    parameterName: c.parameterName ?? null,
    expression: c.expression ?? null,
    targetValue: typeof c.targetValue === 'number' ? cleanNum(c.targetValue) : c.targetValue ?? null,
    value: typeof c.value === 'number' ? cleanNum(c.value) : c.value ?? null,
  }));

  const parameters = (doc.parameters || [])
    .map((p) => ({
      name: String(p.name ?? ''),
      expression: String(p.expression ?? ''),
      value: typeof p.value === 'number' ? cleanNum(p.value) : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const c of constraints) {
    for (const r of c.refs) {
      if (String(r).startsWith('DANGLING:')) {
        danglingRefs.push({ kind: 'constraint_entity', ref: r });
      }
    }
  }

  return {
    [CANONICAL_TAG]: true,
    units: doc.settings?.units ?? 'mm',
    currentLayer: doc.currentLayer ?? '0',
    activeSpace: doc.activeSpace ?? 'model',
    layers,
    blocks,
    groups,
    dimStyles,
    textStyles,
    entities, // exact DRAWORDER preserved!
    layouts,
    constraints,
    parameters,
    danglingRefs,
  };
}

const ANGLE_KEYS = new Set(['startAngle', 'endAngle', 'rotation', 'angle', 'bulge', 'obliqueDeg']);
const EXACT_NUM_KEYS = new Set(['lineweight', 'precision']);

function collectDiffs(exp, act, pathStr, tol, diffs, maxDiffs = 30) {
  if (diffs.length >= maxDiffs) return;
  if (exp === act) return;
  if (typeof exp === 'number' && typeof act === 'number') {
    const leaf = pathStr.split(/[.[\]]/).filter(Boolean).pop() || '';
    const eps = EXACT_NUM_KEYS.has(leaf)
      ? tol.lineweights
      : ANGLE_KEYS.has(leaf)
        ? tol.anglesRad
        : tol.coords;
    if (Number.isFinite(exp) && Number.isFinite(act) && Math.abs(exp - act) <= eps) return;
    diffs.push({ path: pathStr, expected: exp, actual: act, delta: Math.abs(exp - act), tol: eps });
    return;
  }
  if (exp === null || act === null || typeof exp !== 'object' || typeof act !== 'object') {
    diffs.push({ path: pathStr, expected: exp, actual: act });
    return;
  }
  if (Array.isArray(exp) !== Array.isArray(act)) {
    diffs.push({ path: pathStr, expected: exp, actual: act });
    return;
  }
  if (Array.isArray(exp)) {
    if (exp.length !== act.length) {
      diffs.push({ path: `${pathStr}.length`, expected: exp.length, actual: act.length });
      return;
    }
    for (let i = 0; i < exp.length; i++) {
      collectDiffs(exp[i], act[i], `${pathStr}[${i}]`, tol, diffs, maxDiffs);
      if (diffs.length >= maxDiffs) return;
    }
    return;
  }
  const keys = new Set([...Object.keys(exp), ...Object.keys(act)]);
  for (const k of keys) {
    collectDiffs(exp[k], act[k], pathStr ? `${pathStr}.${k}` : k, tol, diffs, maxDiffs);
    if (diffs.length >= maxDiffs) return;
  }
}

export function diffCanonicalF2d(expectedRaw, actualRaw, opts = {}) {
  const tol = { ...DEFAULT_TOLERANCES, ...(opts.tolerances || {}) };
  const exp = canonicalizeF2d(expectedRaw, opts);
  const act = canonicalizeF2d(actualRaw, opts);

  const diffs = [];
  if (act.danglingRefs.length > 0 && !opts.allowDanglingRefs) {
    diffs.push({ path: 'danglingRefs', expected: [], actual: act.danglingRefs });
  }
  for (const field of [
    'units',
    'currentLayer',
    'activeSpace',
    'layers',
    'blocks',
    'groups',
    'dimStyles',
    'textStyles',
    'entities',
    'layouts',
    'constraints',
    'parameters',
  ]) {
    collectDiffs(exp[field], act[field], field, tol, diffs);
  }

  return { ok: diffs.length === 0, diffs, expected: exp, actual: act };
}

export function formatCanonicalDiffs(diffs, maxItems = 5) {
  return (diffs || [])
    .slice(0, maxItems)
    .map((d) =>
      typeof d === 'string'
        ? d
        : `${d.path}: expected=${JSON.stringify(d.expected)} actual=${JSON.stringify(d.actual)}`,
    )
    .join('; ');
}
