import {
  angleBetweenPoints,
  blendCurves,
  booleanLoops2D,
  BooleanOp,
  dist,
  generateHelix2D,
  matBlockTransform,
  Point2D,
  polygonBooleanArea,
  reversePoints,
  reversePolylineVertices,
  sampleArc,
  samplePolyline,
  unitDir,
} from '@geom/index';
import {
  addDimensionBreak,
  alignMultileaders,
  ArcTextEntity,
  auditAndRecoverDocument,
  bindXrefIntoDocument,
  breakEntityAtPoints,
  burstBlockInsert,
  CadDocument,
  CadEntity,
  changeTextCase,
  clipEntitiesToPolygon,
  clipImageEntity,
  clipXrefEntity,
  cloneEntity,
  createArcTextEntity,
  createId,
  createJoggedRadiusDim,
  createQuickDimensions,
  createSuperHatchPattern,
  detectEnclosedLoops,
  entityDistanceToPoint,
  explodeTextToPolylines,
  flattenDocument2D,
  GradientEntity,
  isEntityLocked,
  isEntityVisible,
  layerDeleteForce,
  layerFreezeByEntity,
  layerMakeCurrent,
  layerMerge,
  layerThawAll,
  makeBaseProps,
  RegionEntity,
  resolveDynamicInsertEntities,
  selectEntitiesByFence,
  selectEntitiesByLasso,
  selectSimilarEntities,
  setDimensionInspection,
  spaceDimensionsEvenly,
  syncBlockAttributes,
  transformEntityByMatrix,
} from '@core/index';
import { autoConstrainEntities, bindDimensionAssociations, deleteConstraintsForEntities, solveConstraints } from '@parametric/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

function entityToClosedLoops(ent: CadEntity): Point2D[][] | null {
  if (ent.type === 'region' || ent.type === 'hatch' || ent.type === 'gradient') {
    return ent.loops.length > 0 ? ent.loops : null;
  }
  if (ent.type === 'polyline' && ent.closed && ent.vertices.length >= 3) {
    return [samplePolyline(ent.vertices, true)];
  }
  if (ent.type === 'circle') {
    return [
      sampleArc(
        { center: ent.center, radius: ent.radius, startAngle: 0, endAngle: Math.PI * 2, clockwise: false },
        48,
      ).slice(0, -1),
    ];
  }
  if (ent.type === 'wipeout' && ent.points.length >= 3) {
    return [ent.points];
  }
  return null;
}

function getEndpointAndTangent(ent: CadEntity, nearPt: Point2D): { point: Point2D; tangent: Point2D } | null {
  if (ent.type === 'line') {
    const d1 = dist(nearPt, ent.p1);
    const d2 = dist(nearPt, ent.p2);
    if (d1 <= d2) return { point: ent.p1, tangent: unitDir(ent.p2, ent.p1) };
    return { point: ent.p2, tangent: unitDir(ent.p1, ent.p2) };
  }
  if (ent.type === 'polyline' && !ent.closed && ent.vertices.length >= 2) {
    const v0 = ent.vertices[0];
    const vN = ent.vertices[ent.vertices.length - 1];
    if (dist(nearPt, v0) <= dist(nearPt, vN)) {
      return { point: { x: v0.x, y: v0.y }, tangent: unitDir(ent.vertices[1], v0) };
    }
    return { point: { x: vN.x, y: vN.y }, tangent: unitDir(ent.vertices[ent.vertices.length - 2], vN) };
  }
  if (ent.type === 'spline' && !ent.closed && ent.points.length >= 2) {
    const p0 = ent.points[0];
    const pN = ent.points[ent.points.length - 1];
    if (dist(nearPt, p0) <= dist(nearPt, pN)) {
      return { point: p0, tangent: unitDir(ent.points[1], p0) };
    }
    return { point: pN, tangent: unitDir(ent.points[ent.points.length - 2], pN) };
  }
  if (ent.type === 'arc') {
    const pStart = {
      x: ent.center.x + ent.radius * Math.cos(ent.startAngle),
      y: ent.center.y + ent.radius * Math.sin(ent.startAngle),
    };
    const pEnd = {
      x: ent.center.x + ent.radius * Math.cos(ent.endAngle),
      y: ent.center.y + ent.radius * Math.sin(ent.endAngle),
    };
    if (dist(nearPt, pStart) <= dist(nearPt, pEnd)) {
      return {
        point: pStart,
        tangent: { x: Math.sin(ent.startAngle), y: -Math.cos(ent.startAngle) },
      };
    }
    return {
      point: pEnd,
      tangent: { x: -Math.sin(ent.endAngle), y: Math.cos(ent.endAngle) },
    };
  }
  return null;
}

/**
 * Start any Free2dCad v3.0 command. Returns `null` if `cmd` is handled by core `commandRunner.ts`.
 */
export function tryStartV3Command(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  switch (cmd) {
    // --- DIALOG OPENERS ---
    case 'PARAMETERS':
      return { nextState: null, openDialog: 'parameters', logs: ['PARAMETERS: Opened Parametric Constraints & Variables Manager.'] };
    case 'GEOMCONSTRAINT':
      return { nextState: null, openDialog: 'constraints', dialogTab: 'geom', logs: ['GEOMCONSTRAINT: Opened 2D Geometric Constraint Builder.'] };
    case 'DIMCONSTRAINT':
      return { nextState: null, openDialog: 'constraints', dialogTab: 'dim', logs: ['DIMCONSTRAINT: Opened 2D Dimensional Constraint Builder.'] };
    case 'APPLOAD':
      return { nextState: null, openDialog: 'scripting', dialogTab: 'lisp', logs: ['APPLOAD: Opened CAD LISP Console.'] };
    case 'SCRIPT':
      return { nextState: null, openDialog: 'scripting', dialogTab: 'scr', logs: ['SCRIPT: Opened .SCR Batch Script Runner.'] };
    case 'DWGCOMPARE':
      return { nextState: null, openDialog: 'compare', logs: ['DWGCOMPARE: Opened Visual Revision Compare tool.'] };
    case 'COUNT':
      return { nextState: null, openDialog: 'count', logs: ['COUNT: Opened Automated Object & Block Counter.'] };
    case 'DATAEXTRACTION':
      return { nextState: null, openDialog: 'extract', logs: ['DATAEXTRACTION: Opened BOM / CSV Data Extraction Wizard.'] };
    case 'TOOLPALETTES':
      return { nextState: null, openDialog: 'palettes', logs: ['TOOLPALETTES: Opened 2D CAD Symbol & Dynamic Block Library.'] };
    case 'TOLERANCE':
      return { nextState: null, openDialog: 'tolerance', logs: ['TOLERANCE: Opened ISO/ASME GD&T Feature Control Frame Builder.'] };
    case 'STYLE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'text', logs: ['STYLE: Opened Text Styles Manager.'] };
    case 'DIMSTYLE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'dim', logs: ['DIMSTYLE: Opened Dimension Styles Manager.'] };
    case 'LAYERSTATE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'states', logs: ['LAYERSTATE: Opened Layer States Manager.'] };
    case 'PLOTSTYLE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'ctb', logs: ['PLOTSTYLE: Opened CTB Plot Styles Manager.'] };
    case 'XREF':
      return { nextState: null, openDialog: 'xref', logs: ['XREF: Opened External References Manager.'] };
    case 'TRACE':
      return { nextState: null, openDialog: 'trace', logs: ['TRACE: Opened Non-Destructive Review Trace Manager.'] };
    case 'LAYOUT':
    case 'MVIEW':
    case 'PAGESETUP':
    case 'PUBLISH':
      return { nextState: null, openDialog: 'layouts', logs: [`${cmd}: Opened Layouts, MVIEW Viewports & Multi-Sheet Publish Manager.`] };
    case 'SPELL':
      return { nextState: null, openDialog: 'spell', logs: ['SPELL: Opened Drawing Spell Checker.'] };
    case 'ALIASEDIT':
      return { nextState: null, openDialog: 'aliases', logs: ['ALIASEDIT: Opened Custom Command Alias Editor.'] };
    case 'FIELD':
      return { nextState: null, openDialog: 'field', logs: ['FIELD: Opened Dynamic CAD Field Inserter.'] };
    case 'ATTDEF':
    case 'ATTEDIT':
      return { nextState: null, openDialog: 'attributes', logs: [`${cmd}: Opened Block Attribute Manager (ATTDEF / BATTMAN / ATTEDIT).`] };

    // --- SPECIAL APP ACTIONS ---
    case 'PDFIMPORT':
      return { nextState: null, exportAction: 'pdfImport', logs: ['PDFIMPORT: Choose a vector PDF file to import into editable 2D CAD entities...'] };
    case 'XATTACH':
      return { nextState: null, exportAction: 'xrefAttach', logs: ['XATTACH: Choose a .dwg, .dxf, or .f2d file to attach as External Reference...'] };
    case 'ETRANSMIT':
      return { nextState: null, exportAction: 'etransmit', logs: ['ETRANSMIT: Packaging DWG + DXF + F2D + assets into ZIP archive...'] };
    case 'WBLOCK':
      return { nextState: null, exportAction: 'wblock', logs: ['WBLOCK: Exporting selection/block to standalone .dwg file...'] };
    case 'TEMPLATE':
      return { nextState: null, exportAction: 'saveTemplate', logs: ['TEMPLATE: Saving layers, styles & blocks as .dwt drawing template...'] };
    case 'OOPS':
      return { nextState: null, exportAction: 'oops' };
    case 'MEASUREGEOM':
      return { nextState: null, exportAction: 'toggleQuickMeasure' };
    case 'LAYUNISO':
      return { nextState: null, exportAction: 'layUniso' };

    // --- IMMEDIATE SPACE / VIEW / SETTING COMMANDS ---
    case 'MSPACE':
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, activeSpace: 'model' }),
        logs: ['MSPACE: Switched to Model Space.'],
      };
    case 'PSPACE':
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, activeSpace: d.layouts[0]?.id ?? 'model' }),
        logs: [`PSPACE: Switched to Paper Space (${doc.layouts[0]?.name ?? 'Layout 1'}).`],
      };
    case 'ISOPLANE': {
      const order: Array<'left' | 'top' | 'right'> = ['top', 'right', 'left'];
      const cur = doc.settings.isoplane ?? 'top';
      const nextIso = doc.settings.isometricSnap ? order[(order.indexOf(cur) + 1) % 3] : 'top';
      const enable = !(doc.settings.isometricSnap && cur === 'left');
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          settings: { ...d.settings, isometricSnap: enable, isoplane: nextIso },
        }),
        logs: [
          enable
            ? `ISOPLANE: Isometric drafting ON (${nextIso.toUpperCase()} plane — 30°/90°/150°).`
            : 'ISOPLANE: Isometric drafting OFF (standard orthogonal grid).',
        ],
      };
    }
    case 'VPORTS': {
      const modes: Array<'single' | '2v' | '2h' | '4'> = ['single', '2v', '2h', '4'];
      const cur = doc.tiledVports ?? 'single';
      const next = modes[(modes.indexOf(cur) + 1) % modes.length];
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, tiledVports: next }),
        logs: [`VPORTS: Model Space viewport layout set to "${next.toUpperCase()}".`],
      };
    }
    case 'CANNOSCALE': {
      const scales = [1, 10, 20, 50, 100];
      const cur = doc.settings.annotativeScale ?? 1;
      const next = scales[(scales.indexOf(cur) + 1) % scales.length];
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, annotativeScale: next } }),
        logs: [`CANNOSCALE: Annotative scale set to 1:${next}.`],
      };
    }
    case 'CETRANSPARENCY':
      return {
        nextState: {
          name: 'CETRANSPARENCY',
          step: 0,
          prompt: `Enter default transparency 0–90% (current ${Math.round((doc.settings.defaultTransparency ?? 0) * 100)}%):`,
          options: [
            { label: '0% (Opaque)', keyword: '0' },
            { label: '30%', keyword: '30' },
            { label: '50%', keyword: '50' },
            { label: '70%', keyword: '70' },
          ],
          points: [],
        },
      };

    // --- IMMEDIATE ONE-CLICK DOCUMENT / SELECTION OPERATIONS ---
    case 'AUDIT': {
      const res = auditAndRecoverDocument(doc, true);
      return {
        nextState: null,
        docPatch: res.errorsFixed > 0 ? () => res.doc : undefined,
        pushUndo: res.errorsFixed > 0,
        logs: [
          `AUDIT: Checked ${doc.entities.length} objects — ${res.errorsFound} error(s) found, ${res.errorsFixed} repaired.`,
          ...res.issues.slice(0, 6),
        ],
      };
    }
    case 'FLATTEN': {
      const flat = flattenDocument2D(doc);
      return {
        nextState: null,
        docPatch: () => flat,
        pushUndo: true,
        logs: [`FLATTEN: Normalized ${flat.entities.length} objects to clean 2D Z=0 plane.`],
      };
    }
    case 'ATTSYNC': {
      let nextDoc = doc;
      const names = Object.keys(doc.blocks);
      for (const n of names) nextDoc = syncBlockAttributes(nextDoc, n);
      return {
        nextState: null,
        docPatch: () => nextDoc,
        pushUndo: true,
        logs: [`ATTSYNC: Synchronized attributes across ${names.length} block definition(s).`],
      };
    }
    case 'LAYTHW':
      return {
        nextState: null,
        docPatch: (d) => layerThawAll(d),
        pushUndo: true,
        logs: ['LAYTHW: All frozen layers thawed.'],
      };
    case 'LAYFRZ':
    case 'LAYMCUR':
    case 'LAYMRG':
    case 'LAYDEL': {
      if (selectedIds.size === 0) {
        return { nextState: null, logs: [`${cmd}: Select an object on the target layer first.`] };
      }
      const ent = doc.entities.find((e) => selectedIds.has(e.id));
      if (!ent) return { nextState: null };
      if (cmd === 'LAYFRZ') {
        return {
          nextState: null,
          docPatch: (d) => layerFreezeByEntity(d, ent.layer),
          pushUndo: true,
          selection: new Set(),
          logs: [`LAYFRZ: Froze layer "${ent.layer}".`],
        };
      }
      if (cmd === 'LAYMCUR') {
        return {
          nextState: null,
          docPatch: (d) => layerMakeCurrent(d, ent.layer),
          logs: [`LAYMCUR: Current layer set to "${ent.layer}".`],
        };
      }
      if (cmd === 'LAYMRG') {
        if (ent.layer === doc.currentLayer) {
          return { nextState: null, logs: ['LAYMRG: Selected object is already on the current layer. Switch current layer to the destination layer first.'] };
        }
        return {
          nextState: null,
          docPatch: (d) => layerMerge(d, ent.layer, d.currentLayer),
          pushUndo: true,
          logs: [`LAYMRG: Merged layer "${ent.layer}" into "${doc.currentLayer}".`],
        };
      }
      if (ent.layer === '0') {
        return { nextState: null, logs: ['LAYDEL: Layer "0" cannot be deleted.'] };
      }
      return {
        nextState: null,
        docPatch: (d) => layerDeleteForce(d, ent.layer),
        pushUndo: true,
        selection: new Set(),
        logs: [`LAYDEL: Deleted layer "${ent.layer}" and all entities on it.`],
      };
    }
    case 'SELECTSIMILAR': {
      if (selectedIds.size === 0) {
        return { nextState: null, logs: ['SELECTSIMILAR: Select at least one seed object first.'] };
      }
      const nextSel = selectSimilarEntities(doc, selectedIds, { matchLayer: true });
      return {
        nextState: null,
        selection: nextSel,
        logs: [`SELECTSIMILAR: Selected ${nextSel.size} matching object(s).`],
      };
    }
    case 'AUTOCONSTRAINT': {
      const targetIds =
        selectedIds.size > 0 ? [...selectedIds] : doc.entities.filter((e) => isEntityVisible(e, doc)).map((e) => e.id);
      const found = autoConstrainEntities(doc, targetIds);
      if (found.length === 0) {
        return { nextState: null, logs: ['AUTOCONSTRAINT: No new geometric constraints detected.'] };
      }
      return {
        nextState: null,
        docPatch: (d) => {
          const withCon = { ...d, constraints: [...(d.constraints ?? []), ...found] };
          return solveConstraints(withCon).doc;
        },
        pushUndo: true,
        logs: [`AUTOCONSTRAINT: Applied ${found.length} geometric constraint(s) and solved.`],
      };
    }
    case 'DELCONSTRAINT': {
      const ids = selectedIds.size > 0 ? [...selectedIds] : undefined;
      return {
        nextState: null,
        docPatch: (d) => deleteConstraintsForEntities(d, ids),
        pushUndo: true,
        logs: [ids ? `DELCONSTRAINT: Removed constraints on ${ids.length} object(s).` : 'DELCONSTRAINT: Cleared all constraints in drawing.'],
      };
    }
    case 'REVERSE': {
      if (selectedIds.size === 0) return { nextState: null, logs: ['REVERSE: Select line(s), arc(s), polyline(s), or spline(s) first.'] };
      let count = 0;
      const patch = (d: CadDocument): CadDocument => ({
        ...d,
        entities: d.entities.map((e) => {
          if (!selectedIds.has(e.id) || isEntityLocked(e, d)) return e;
          if (e.type === 'line') {
            count++;
            return { ...e, p1: e.p2, p2: e.p1 };
          }
          if (e.type === 'arc') {
            count++;
            return { ...e, startAngle: e.endAngle, endAngle: e.startAngle, clockwise: !e.clockwise };
          }
          if (e.type === 'polyline') {
            count++;
            return { ...e, vertices: reversePolylineVertices(e.vertices, e.closed) };
          }
          if (e.type === 'spline') {
            count++;
            return { ...e, points: reversePoints(e.points) };
          }
          return e;
        }),
      });
      const preview = patch(doc);
      return {
        nextState: null,
        docPatch: () => preview,
        pushUndo: count > 0,
        logs: [`REVERSE: Reversed direction on ${count} object(s).`],
      };
    }
    case 'SPLINEDIT': {
      const sp = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'spline');
      if (!sp || sp.type !== 'spline') {
        return { nextState: null, logs: ['SPLINEDIT: Select a Spline first.'] };
      }
      return {
        nextState: {
          name: 'SPLINEDIT',
          step: 0,
          prompt: `SPLINEDIT (${sp.mode === 'cv' ? 'CV' : 'Fit'}, ${sp.closed ? 'Closed' : 'Open'}): Choose [CV/Fit/Close/Reverse]:`,
          options: [
            { label: 'NURBS CV Mode', keyword: 'CV' },
            { label: 'Fit Mode', keyword: 'FIT' },
            { label: sp.closed ? 'Open' : 'Close', keyword: 'CLOSE' },
            { label: 'Reverse', keyword: 'REVERSE' },
          ],
          points: [],
          entityIds: [sp.id],
        },
      };
    }
    case 'REGION': {
      if (selectedIds.size === 0) return { nextState: null, logs: ['REGION: Select closed polyline(s) or circle(s) to convert into 2D Region(s).'] };
      const created: RegionEntity[] = [];
      const rmIds = new Set<string>();
      for (const e of doc.entities) {
        if (!selectedIds.has(e.id) || isEntityLocked(e, doc)) continue;
        const loops = entityToClosedLoops(e);
        if (loops && e.type !== 'region') {
          rmIds.add(e.id);
          created.push({
            ...makeBaseProps(doc),
            layer: e.layer,
            color: e.color,
            type: 'region',
            loops,
            fillOpacity: 0.16,
          });
        }
      }
      if (created.length === 0) {
        return { nextState: null, logs: ['REGION: No closed shapes found in selection.'] };
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => !rmIds.has(e.id)), ...created] }),
        pushUndo: true,
        selection: new Set(created.map((r) => r.id)),
        logs: [`REGION: Created ${created.length} 2D Region(s) ready for UNION / SUBTRACT / INTERSECT.`],
      };
    }
    case 'UNION':
    case 'SUBTRACT':
    case 'INTERSECT': {
      // Preserve explicit selection order (critical for SUBTRACT: first selected = base, rest = cutters!)
      const byId = new Map(doc.entities.map((e) => [e.id, e]));
      const sel = Array.from(selectedIds)
        .map((id) => byId.get(id))
        .filter((e): e is CadEntity => !!e && !isEntityLocked(e, doc));
      const loopEntities = sel
        .map((e) => ({ entity: e, loops: entityToClosedLoops(e) }))
        .filter((x): x is { entity: CadEntity; loops: Point2D[][] } => x.loops !== null);
      if (loopEntities.length < 2) {
        return {
          nextState: null,
          logs: [`${cmd}: Select at least 2 closed Regions, Polylines, or Circles first (for SUBTRACT, select the base shape first, then Shift-select cutters).`],
        };
      }
      const op: BooleanOp = cmd === 'UNION' ? 'union' : cmd === 'SUBTRACT' ? 'subtract' : 'intersect';
      let resultLoops = loopEntities[0].loops;
      for (let i = 1; i < loopEntities.length; i++) {
        resultLoops = booleanLoops2D(resultLoops, loopEntities[i].loops, op);
      }
      const rmIds = new Set(loopEntities.map((x) => x.entity.id));
      if (resultLoops.length === 0) {
        return { nextState: null, logs: [`${cmd}: Boolean result is empty (disjoint or fully erased).`] };
      }
      const reg: RegionEntity = {
        ...makeBaseProps(doc),
        layer: loopEntities[0].entity.layer,
        color: loopEntities[0].entity.color,
        type: 'region',
        loops: resultLoops,
        fillOpacity: 0.18,
      };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => !rmIds.has(e.id)), reg] }),
        pushUndo: true,
        selection: new Set([reg.id]),
        logs: [
          `${cmd}: Boolean ${op} succeeded (${resultLoops.length} loop(s), area ${polygonBooleanArea(resultLoops).toFixed(2)}).`,
        ],
      };
    }
    case 'TXTEXP': {
      const targets = doc.entities.filter(
        (e) => selectedIds.has(e.id) && (e.type === 'text' || e.type === 'mtext') && !isEntityLocked(e, doc),
      );
      if (targets.length === 0) return { nextState: null, logs: ['TXTEXP: Select TEXT or MTEXT objects first.'] };
      const strokes: CadEntity[] = [];
      const rm = new Set<string>();
      for (const t of targets) {
        if (t.type === 'text' || t.type === 'mtext') {
          rm.add(t.id);
          strokes.push(...explodeTextToPolylines(t));
        }
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => !rm.has(e.id)), ...strokes] }),
        pushUndo: true,
        selection: new Set(strokes.map((s) => s.id)),
        logs: [`TXTEXP: Exploded ${targets.length} text object(s) into ${strokes.length} vector polyline strokes.`],
      };
    }
    case 'BURST': {
      const inserts = doc.entities.filter(
        (e) => selectedIds.has(e.id) && e.type === 'insert' && !isEntityLocked(e, doc),
      );
      if (inserts.length === 0) return { nextState: null, logs: ['BURST: Select one or more Block Inserts first.'] };
      const added: CadEntity[] = [];
      const rm = new Set<string>();
      for (const ins of inserts) {
        if (ins.type === 'insert') {
          rm.add(ins.id);
          added.push(...burstBlockInsert(ins, doc));
        }
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => !rm.has(e.id)), ...added] }),
        pushUndo: true,
        selection: new Set(added.filter((a) => isEntityVisible(a, doc)).map((a) => a.id)),
        logs: [`BURST: Burst ${inserts.length} block(s) into ${added.length} objects preserving attribute text.`],
      };
    }
    case 'TCASE': {
      if (selectedIds.size === 0) return { nextState: null, logs: ['TCASE: Select TEXT, MTEXT, LEADER, ARCTEXT, or TABLE objects first.'] };
      return {
        nextState: {
          name: 'TCASE',
          step: 0,
          prompt: 'TCASE: Choose case transformation [Upper/Lower/Title/Sentence/Toggle]:',
          options: [
            { label: 'UPPERCASE', keyword: 'UPPER' },
            { label: 'lowercase', keyword: 'LOWER' },
            { label: 'Title Case', keyword: 'TITLE' },
            { label: 'Sentence case', keyword: 'SENTENCE' },
            { label: 'tOGGLE', keyword: 'TOGGLE' },
          ],
          points: [],
          entityIds: [...selectedIds],
        },
      };
    }
    case 'ARCTEXT': {
      const arc = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'arc');
      if (!arc || arc.type !== 'arc') {
        return { nextState: null, logs: ['ARCTEXT: Select an Arc first, then run ARCTEXT.'] };
      }
      return {
        nextState: {
          name: 'ARCTEXT',
          step: 0,
          prompt: 'ARCTEXT: Type text to place along the selected arc:',
          options: [],
          points: [],
          entityIds: [arc.id],
        },
        expectText: true,
      };
    }
    case 'SUPERHATCH': {
      const blkNames = Object.keys(doc.blocks);
      const boundary = doc.entities.find((e) => selectedIds.has(e.id) && entityToClosedLoops(e) !== null);
      if (blkNames.length === 0 || !boundary) {
        return { nextState: null, logs: ['SUPERHATCH: Requires at least 1 Block in the drawing and 1 selected closed boundary.'] };
      }
      return {
        nextState: {
          name: 'SUPERHATCH',
          step: 0,
          prompt: `SUPERHATCH Choose block to tile [${blkNames.slice(0, 6).join('/')}]:`,
          options: blkNames.slice(0, 6).map((b) => ({ label: b, keyword: b })),
          points: [],
          entityIds: [boundary.id],
          mode: blkNames[0],
        },
        expectText: true,
      };
    }
    case 'NCOPY': {
      const parent = doc.entities.find(
        (e) => selectedIds.has(e.id) && (e.type === 'insert' || e.type === 'xref'),
      );
      if (!parent || (parent.type !== 'insert' && parent.type !== 'xref')) {
        return { nextState: null, logs: ['NCOPY: Select a Block Insert or Xref first.'] };
      }
      let worldChildren: CadEntity[];
      if (parent.type === 'insert') {
        worldChildren = resolveDynamicInsertEntities(parent, doc, { applyLayerVisibility: false });
      } else {
        const m = matBlockTransform(parent.position, parent.rotation, parent.scaleX, parent.scaleY, { x: 0, y: 0 });
        worldChildren = parent.entities.map((c) => transformEntityByMatrix(c, m));
      }
      if (parent.clipPolygon && parent.clipPolygon.length >= 3) {
        worldChildren = clipEntitiesToPolygon(worldChildren, parent.clipPolygon, doc);
      }
      worldChildren = worldChildren.map((c) => cloneEntity(c, true));
      if (worldChildren.length === 0) return { nextState: null, logs: ['NCOPY: No nested geometry found.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...worldChildren] }),
        pushUndo: true,
        selection: new Set(worldChildren.filter((c) => isEntityVisible(c, doc)).map((c) => c.id)),
        logs: [`NCOPY: Copied ${worldChildren.length} nested object(s) in world coordinates into main drawing.`],
      };
    }
    case 'XBIND': {
      const xr = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'xref');
      if (!xr) return { nextState: null, logs: ['XBIND: Select an Xref object first.'] };
      return {
        nextState: null,
        docPatch: (d) => bindXrefIntoDocument(d, xr.id, 'bind'),
        pushUndo: true,
        selection: new Set(),
        logs: [`XBIND: Bound Xref "${xr.type === 'xref' ? xr.name : ''}" permanently as a Block (clipping preserved).`],
      };
    }
    case 'QDIM': {
      if (selectedIds.size === 0) return { nextState: null, logs: ['QDIM: Select geometry objects first.'] };
      const dims = createQuickDimensions(doc, [...selectedIds], doc.dimStyle.textHeight * 3, 'horizontal').map((dim) =>
        bindDimensionAssociations({ ...dim, ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}) }, doc, 1e-2),
      );
      if (dims.length === 0) return { nextState: null, logs: ['QDIM: Need at least 2 distinct X positions in selection.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...dims] }),
        pushUndo: true,
        logs: [`QDIM: Created ${dims.length} chained associative horizontal dimension(s).`],
      };
    }
    case 'DIMSPACE': {
      const dims = doc.entities.filter((e) => selectedIds.has(e.id) && e.type === 'dimension').map((e) => e.id);
      if (dims.length < 2) return { nextState: null, logs: ['DIMSPACE: Select 2 or more dimensions first.'] };
      return {
        nextState: null,
        docPatch: (d) => spaceDimensionsEvenly(d, dims, d.dimStyle.textHeight * 2.5),
        pushUndo: true,
        logs: [`DIMSPACE: Evenly spaced ${dims.length} dimensions.`],
      };
    }
    case 'DIMINSPECT': {
      const dim = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'dimension');
      if (!dim) return { nextState: null, logs: ['DIMINSPECT: Select a dimension first.'] };
      return {
        nextState: null,
        docPatch: (d) => setDimensionInspection(d, dim.id, { shape: 'round', label: 'INSP', rate: '100%' }),
        pushUndo: true,
        logs: ['DIMINSPECT: Added 100% inspection capsule to dimension.'],
      };
    }
    case 'MLEADERALIGN': {
      const leaders = doc.entities.filter((e): e is Extract<CadEntity, { type: 'leader' }> => selectedIds.has(e.id) && e.type === 'leader');
      if (leaders.length < 2) return { nextState: null, logs: ['MLEADERALIGN: Select 2 or more Leaders first.'] };
      const firstPts = leaders[0].points;
      const alignX = firstPts.length > 0 ? firstPts[firstPts.length - 1].x : 0;
      const leaderIds = leaders.map((e) => e.id);
      return {
        nextState: null,
        docPatch: (d) => alignMultileaders(d, leaderIds, alignX),
        pushUndo: true,
        logs: [`MLEADERALIGN: Aligned ${leaderIds.length} leaders cleanly to X=${alignX.toFixed(1)}.`],
      };
    }
    case 'GOTOURL': {
      const ent = doc.entities.find((e) => selectedIds.has(e.id));
      if (!ent) return { nextState: null, logs: ['GOTOURL: Select an object first.'] };
      return {
        nextState: {
          name: 'GOTOURL',
          step: 0,
          prompt: `GOTOURL: Enter hyperlink URL for selected object (current: ${ent.url ?? 'none'}):`,
          options: [],
          points: [],
          entityIds: [ent.id],
        },
        expectText: true,
      };
    }

    // --- MULTI-STEP INTERACTIVE CANVAS COMMANDS ---
    case 'GRADIENT':
      return {
        nextState: {
          name: 'GRADIENT',
          step: 0,
          prompt: 'GRADIENT: Click inside a closed area (or choose style [Linear/Radial/Cylindrical]):',
          options: [
            { label: 'Linear', keyword: 'LINEAR' },
            { label: 'Radial', keyword: 'RADIAL' },
            { label: 'Cylindrical', keyword: 'CYLINDRICAL' },
          ],
          points: [],
          mode: 'linear',
        },
      };
    case 'HELIX':
      return {
        nextState: {
          name: 'HELIX',
          step: 0,
          prompt: 'HELIX (2D Spiral): Specify center point:',
          options: [],
          points: [],
        },
      };
    case 'SKETCH':
      return {
        nextState: {
          name: 'SKETCH',
          step: 0,
          prompt: 'SKETCH: Pick points to sketch freehand polyline (Enter to finish):',
          options: [{ label: 'Finish', keyword: 'DONE' }],
          points: [],
        },
      };
    case 'SPLINECV':
      return {
        nextState: {
          name: 'SPLINECV',
          step: 0,
          prompt: 'SPLINECV (NURBS Control Vertices): Specify first control vertex:',
          options: [{ label: 'Close', keyword: 'C' }],
          points: [],
        },
      };
    case 'ELLIPSEARC':
      return {
        nextState: {
          name: 'ELLIPSEARC',
          step: 0,
          prompt: 'ELLIPSEARC: Specify center of elliptical arc:',
          options: [],
          points: [],
        },
      };
    case 'BLEND':
      return {
        nextState: {
          name: 'BLEND',
          step: 0,
          prompt: 'BLEND: Pick first open curve near endpoint to blend:',
          options: [],
          points: [],
          entityIds: [],
          clickPoints: [],
        },
      };
    case 'BREAKATPOINT':
      return {
        nextState: {
          name: 'BREAKATPOINT',
          step: 0,
          prompt: 'BREAKATPOINT: Pick object and split point:',
          options: [],
          points: [],
        },
      };
    case 'DIMJOGGED':
      return {
        nextState: {
          name: 'DIMJOGGED',
          step: 0,
          prompt: 'DIMJOGGED: Pick a Circle or Arc:',
          options: [],
          points: [],
          entityIds: [],
        },
      };
    case 'DIMBREAK':
      return {
        nextState: {
          name: 'DIMBREAK',
          step: 0,
          prompt: 'DIMBREAK: Click on a dimension line where you want a visual break gap:',
          options: [],
          points: [],
        },
      };
    case 'XCLIP':
    case 'IMAGECLIP': {
      const target = doc.entities.find(
        (e) => selectedIds.has(e.id) && (e.type === 'xref' || e.type === 'image'),
      );
      if (!target) {
        return { nextState: null, logs: [`${cmd}: Select an Xref or Image first.`] };
      }
      return {
        nextState: {
          name: cmd,
          step: 0,
          prompt: `${cmd}: Pick first corner of clip boundary (or [Off] to remove clip):`,
          options: [{ label: 'Off (Unclip)', keyword: 'OFF' }],
          points: [],
          entityIds: [target.id],
        },
      };
    }
    case 'LASSO':
      return {
        nextState: {
          name: 'LASSO',
          step: 0,
          mode: 'crossing',
          prompt: 'LASSO (Crossing): Click vertices of selection lasso or [Window/Crossing] (Enter to apply):',
          options: [
            { label: 'Window', keyword: 'WINDOW' },
            { label: 'Crossing', keyword: 'CROSSING' },
            { label: 'Apply Selection', keyword: 'DONE' },
          ],
          points: [],
        },
      };
    case 'FENCE':
      return {
        nextState: {
          name: 'FENCE',
          step: 0,
          prompt: 'FENCE: Click vertices of selection fence (Enter to apply):',
          options: [{ label: 'Apply Selection', keyword: 'DONE' }],
          points: [],
        },
      };

    default:
      return null;
  }
}

export function tryHandleV3CommandPoint(
  state: ActiveCommandState,
  pt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  switch (state.name) {
    case 'GRADIENT': {
      const loops = detectEnclosedLoops(doc, pt);
      if (!loops) return { nextState: state, logs: ['GRADIENT: No closed boundary found at that point.'] };
      const style = (state.mode as GradientEntity['gradientStyle']) || 'linear';
      const ent: GradientEntity = {
        ...makeBaseProps(doc),
        layer: doc.layers.some((l) => l.name === 'HATCH') ? 'HATCH' : doc.currentLayer,
        type: 'gradient',
        loops,
        color1: '#0ea5e9',
        color2: '#1e3a8a',
        gradientStyle: style,
        angle: 45,
        opacity: 0.65,
      };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: [`GRADIENT: Created ${style} gradient fill.`],
      };
    }

    case 'HELIX': {
      if (state.step === 0) {
        return {
          nextState: { ...state, step: 1, points: [pt], basePoint: pt, prompt: 'HELIX: Specify base (start) radius point:' },
        };
      }
      if (state.step === 1) {
        const r1 = Math.max(1, dist(state.points[0], pt));
        return {
          nextState: {
            ...state,
            step: 2,
            points: [...state.points, pt],
            numbers: [r1],
            prompt: `HELIX (R1=${r1.toFixed(1)}): Specify outer (top) radius point:`,
          },
        };
      }
      const r1 = state.numbers?.[0] ?? 10;
      const r2 = Math.max(1, dist(state.points[0], pt));
      const spiralPts = generateHelix2D(state.points[0], r1, r2, 3, true, 32);
      const ent: CadEntity = {
        ...makeBaseProps(doc),
        type: 'polyline',
        vertices: spiralPts.map((p) => ({ x: p.x, y: p.y })),
        closed: false,
      };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: [`HELIX: Created 3-turn 2D spiral (R1=${r1.toFixed(1)}, R2=${r2.toFixed(1)}).`],
      };
    }

    case 'SKETCH':
    case 'SPLINECV':
    case 'LASSO':
    case 'FENCE':
      return {
        nextState: {
          ...state,
          points: [...state.points, pt],
          basePoint: pt,
          prompt: `${state.name}: ${state.points.length + 1} point(s) — pick next point or press Enter:`,
        },
      };

    case 'ELLIPSEARC': {
      if (state.step === 0) {
        return { nextState: { ...state, step: 1, points: [pt], basePoint: pt, prompt: 'ELLIPSEARC: Specify major axis endpoint:' } };
      }
      if (state.step === 1) {
        return { nextState: { ...state, step: 2, points: [...state.points, pt], prompt: 'ELLIPSEARC: Specify minor axis radius point:' } };
      }
      if (state.step === 2) {
        return { nextState: { ...state, step: 3, points: [...state.points, pt], prompt: 'ELLIPSEARC: Specify start angle point:' } };
      }
      if (state.step === 3) {
        return { nextState: { ...state, step: 4, points: [...state.points, pt], prompt: 'ELLIPSEARC: Specify end angle point:' } };
      }
      const [c, majPt, minPt, sPt] = state.points;
      const rx = Math.max(1, dist(c, majPt));
      const ry = Math.max(1, dist(c, minPt));
      const rot = angleBetweenPoints(c, majPt);
      const a1 = angleBetweenPoints(c, sPt) - rot;
      const a2 = angleBetweenPoints(c, pt) - rot;
      const ent: CadEntity = {
        ...makeBaseProps(doc),
        type: 'ellipse',
        center: c,
        rx,
        ry,
        rotation: rot,
        startAngle: a1,
        endAngle: a2,
      };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: ['ELLIPSEARC: Created elliptical arc.'],
      };
    }

    case 'BLEND': {
      const hit = doc.entities
        .filter((e) => isEntityVisible(e, doc) && !isEntityLocked(e, doc))
        .map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) }))
        .sort((a, b) => a.d - b.d)[0];
      if (!hit || hit.d > pickTol * 2) return { nextState: state, logs: ['BLEND: No curve found at click point.'] };
      if (state.step === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.e.id],
            clickPoints: [pt],
            prompt: 'BLEND: Pick second open curve near endpoint to blend:',
          },
        };
      }
      const first = doc.entities.find((e) => e.id === state.entityIds?.[0]);
      if (!first) return { nextState: null };
      const g1 = getEndpointAndTangent(first, state.clickPoints?.[0] ?? pt);
      const g2 = getEndpointAndTangent(hit.e, pt);
      if (!g1 || !g2) return { nextState: null, logs: ['BLEND: Both objects must be open curves (Line, Arc, open Polyline, or Spline).'] };
      const pts = blendCurves(g1.point, g1.tangent, g2.point, g2.tangent, 24);
      const ent: CadEntity = {
        ...makeBaseProps(doc),
        type: 'spline',
        points: pts.filter((_, i) => i % 4 === 0 || i === pts.length - 1),
        closed: false,
      };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: ['BLEND: Created tangent-continuous blend spline between curves.'],
      };
    }

    case 'BREAKATPOINT': {
      const hit = doc.entities
        .filter((e) => isEntityVisible(e, doc) && !isEntityLocked(e, doc))
        .map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) }))
        .sort((a, b) => a.d - b.d)[0];
      if (!hit || hit.d > pickTol * 2) return { nextState: state, logs: ['BREAKATPOINT: No line, arc, or circle at click point.'] };
      const parts = breakEntityAtPoints(hit.e, pt, pt);
      if (!parts || parts.length === 0) return { nextState: null, logs: ['BREAKATPOINT: Could not split selected object at that point.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => e.id !== hit.e.id), ...parts] }),
        pushUndo: true,
        logs: [`BREAKATPOINT: Split ${hit.e.type.toUpperCase()} into ${parts.length} segment(s).`],
      };
    }

    case 'DIMJOGGED': {
      if (state.step === 0) {
        const hit = doc.entities
          .filter((e) => isEntityVisible(e, doc) && (e.type === 'circle' || e.type === 'arc'))
          .map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) }))
          .sort((a, b) => a.d - b.d)[0];
        if (!hit || hit.d > pickTol * 2.5 || (hit.e.type !== 'circle' && hit.e.type !== 'arc')) {
          return { nextState: state, logs: ['DIMJOGGED: Pick a Circle or Arc.'] };
        }
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.e.id],
            points: [hit.e.center, pt],
            prompt: 'DIMJOGGED: Specify jogged override center location:',
          },
        };
      }
      if (state.step === 1) {
        return {
          nextState: {
            ...state,
            step: 2,
            points: [...state.points, pt],
            prompt: 'DIMJOGGED: Specify dimension text location:',
          },
        };
      }
      const [center, rim, jogCenter] = state.points;
      const rawDim = createJoggedRadiusDim(doc, center, rim, jogCenter, pt);
      const dim = bindDimensionAssociations(
        { ...rawDim, ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}) },
        doc,
        1e-2,
        state.entityIds?.[0],
      );
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, dim] }),
        pushUndo: true,
        logs: ['DIMJOGGED: Created associative jogged radius dimension.'],
      };
    }

    case 'DIMBREAK': {
      const hit = doc.entities
        .filter((e) => isEntityVisible(e, doc) && e.type === 'dimension')
        .map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) }))
        .sort((a, b) => a.d - b.d)[0];
      if (!hit || hit.d > pickTol * 3) return { nextState: state, logs: ['DIMBREAK: Click closer to a dimension line.'] };
      return {
        nextState: null,
        docPatch: (d) => addDimensionBreak(d, hit.e.id, pt),
        pushUndo: true,
        logs: ['DIMBREAK: Added break gap on dimension line.'],
      };
    }

    case 'XCLIP':
    case 'IMAGECLIP': {
      if (state.step === 0) {
        return {
          nextState: { ...state, step: 1, points: [pt], basePoint: pt, prompt: `${state.name}: Pick opposite corner of rectangular clip boundary:` },
        };
      }
      const p1 = state.points[0];
      const poly: Point2D[] = [
        { x: Math.min(p1.x, pt.x), y: Math.min(p1.y, pt.y) },
        { x: Math.max(p1.x, pt.x), y: Math.min(p1.y, pt.y) },
        { x: Math.max(p1.x, pt.x), y: Math.max(p1.y, pt.y) },
        { x: Math.min(p1.x, pt.x), y: Math.max(p1.y, pt.y) },
      ];
      const targetId = state.entityIds?.[0];
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => {
            if (e.id !== targetId) return e;
            if (e.type === 'xref') return clipXrefEntity(e, poly);
            if (e.type === 'image') return clipImageEntity(e, poly);
            return e;
          }),
        }),
        pushUndo: true,
        logs: [`${state.name}: Applied rectangular clip boundary.`],
      };
    }

    default:
      return null;
  }
}

export function tryHandleV3CommandInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
): CommandActionResult | null {
  const kw = rawInput.trim().toUpperCase();
  switch (state.name) {
    case 'GRADIENT':
      if (kw === 'LINEAR' || kw === 'RADIAL' || kw === 'CYLINDRICAL') {
        return {
          nextState: { ...state, mode: kw.toLowerCase(), prompt: `GRADIENT (${kw}): Click inside closed area:` },
          logs: [`Gradient style set to ${kw}.`],
        };
      }
      return null;

    case 'HELIX': {
      const val = Number(rawInput.trim());
      if (Number.isFinite(val) && val > 0) {
        if (state.step === 1 && state.points.length >= 1) {
          return {
            nextState: {
              ...state,
              step: 2,
              numbers: [val],
              prompt: `HELIX (R1=${val.toFixed(1)}): Specify outer (top) radius or point:`,
            },
          };
        }
        if (state.step === 2 && state.points.length >= 1) {
          const r1 = state.numbers?.[0] ?? 10;
          const r2 = val;
          const spiralPts = generateHelix2D(state.points[0], r1, r2, 3, true, 32);
          const ent: CadEntity = {
            ...makeBaseProps(doc),
            type: 'polyline',
            vertices: spiralPts.map((p) => ({ x: p.x, y: p.y })),
            closed: false,
          };
          return {
            nextState: null,
            docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
            pushUndo: true,
            logs: [`HELIX: Created 3-turn 2D spiral (R1=${r1.toFixed(1)}, R2=${r2.toFixed(1)}).`],
          };
        }
      }
      return null;
    }

    case 'CETRANSPARENCY': {
      const raw = rawInput.trim();
      if (raw === '') {
        const currentPct = Math.round((doc.settings.defaultTransparency ?? 0) * 100);
        return {
          nextState: null,
          logs: [`CETRANSPARENCY: Kept default object transparency at ${currentPct}%.`],
        };
      }
      const val = Number(raw);
      if (!Number.isFinite(val) || val < 0 || val > 90) {
        return { nextState: state, logs: ['Enter a number between 0 and 90.'] };
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, defaultTransparency: val / 100 } }),
        logs: [`CETRANSPARENCY: Default object transparency set to ${val}%.`],
      };
    }

    case 'SPLINEDIT': {
      const id = state.entityIds?.[0];
      if (!id) return { nextState: null };
      if (kw === 'CV' || kw === 'FIT') {
        const mode = kw === 'CV' ? 'cv' : 'fit';
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) => (e.id === id && e.type === 'spline' ? { ...e, mode } : e)),
          }),
          pushUndo: true,
          logs: [`SPLINEDIT: Switched spline to ${kw} mode.`],
        };
      }
      if (kw === 'CLOSE' || kw === 'C' || kw === 'OPEN') {
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) =>
              e.id === id && e.type === 'spline'
                ? { ...e, closed: !e.closed, knots: undefined }
                : e,
            ),
          }),
          pushUndo: true,
          logs: ['SPLINEDIT: Toggled spline Close/Open.'],
        };
      }
      if (kw === 'REVERSE' || kw === 'R') {
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) => {
              if (e.id !== id || e.type !== 'spline') return e;
              const revPoints = reversePoints(e.points);
              const revWeights = e.weights ? reversePoints(e.weights) : undefined;
              let revKnots: number[] | undefined;
              if (e.knots && e.knots.length >= 2) {
                const kSum = e.knots[0] + e.knots[e.knots.length - 1];
                revKnots = reversePoints(e.knots).map((k) => kSum - k);
              }
              return {
                ...e,
                points: revPoints,
                ...(revWeights ? { weights: revWeights } : {}),
                ...(revKnots ? { knots: revKnots } : {}),
              };
            }),
          }),
          pushUndo: true,
          logs: ['SPLINEDIT: Reversed spline control points.'],
        };
      }
      return { nextState: null };
    }

    case 'TCASE': {
      const modeMap: Record<string, 'upper' | 'lower' | 'title' | 'sentence' | 'toggle'> = {
        UPPER: 'upper',
        U: 'upper',
        LOWER: 'lower',
        L: 'lower',
        TITLE: 'title',
        T: 'title',
        SENTENCE: 'sentence',
        S: 'sentence',
        TOGGLE: 'toggle',
      };
      const mode = modeMap[kw];
      if (!mode) return { nextState: state, logs: ['Choose UPPER, LOWER, TITLE, SENTENCE, or TOGGLE.'] };
      const idSet = new Set(state.entityIds ?? []);
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => (idSet.has(e.id) ? changeTextCase([e], mode)[0] : e)),
        }),
        pushUndo: true,
        logs: [`TCASE: Converted text case to ${mode.toUpperCase()}.`],
      };
    }

    case 'ARCTEXT': {
      const text = rawInput.trim();
      const arc = doc.entities.find((e) => e.id === state.entityIds?.[0] && e.type === 'arc');
      if (!text || !arc || arc.type !== 'arc') return { nextState: null };
      const ent: ArcTextEntity = createArcTextEntity({
        ...makeBaseProps(doc),
        layer: doc.layers.some((l) => l.name === 'TEXT') ? 'TEXT' : doc.currentLayer,
        center: { ...arc.center },
        radius: arc.radius,
        startAngle: arc.startAngle,
        endAngle: arc.endAngle,
        text,
        height: doc.settings.textHeight || 10,
        side: 'convex',
        offsetFromArc: 4,
      });
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        selection: new Set([ent.id]),
        logs: [`ARCTEXT: Placed "${text}" along arc.`],
      };
    }

    case 'GOTOURL': {
      const url = rawInput.trim();
      const id = state.entityIds?.[0];
      if (!id) return { nextState: null };
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => (e.id === id ? { ...e, url: url || undefined } : e)),
        }),
        pushUndo: true,
        logs: [url ? `GOTOURL: Attached hyperlink "${url}".` : 'GOTOURL: Removed hyperlink.'],
      };
    }

    case 'XCLIP':
    case 'IMAGECLIP':
      if (kw === 'OFF') {
        const targetId = state.entityIds?.[0];
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) => {
              if (e.id !== targetId) return e;
              if (e.type === 'xref') return clipXrefEntity(e, undefined);
              if (e.type === 'image') return clipImageEntity(e, undefined);
              return e;
            }),
          }),
          pushUndo: true,
          logs: [`${state.name}: Removed clip boundary.`],
        };
      }
      return null;

    case 'SKETCH':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === '' || kw === 'DONE') {
        if (state.points.length < 2) return { nextState: null };
        const ent: CadEntity = {
          ...makeBaseProps(doc),
          type: 'polyline',
          vertices: state.points.map((p) => ({ x: p.x, y: p.y })),
          closed: false,
        };
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
          pushUndo: true,
          logs: [`SKETCH: Created freehand sketch (${state.points.length} vertices).`],
        };
      }
      return null;

    case 'SPLINECV':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === '' || kw === 'DONE' || kw === 'C') {
        if (state.points.length < 2) return { nextState: null };
        const ent: CadEntity = {
          ...makeBaseProps(doc),
          type: 'spline',
          points: state.points,
          closed: kw === 'C',
          mode: 'cv',
          degree: 3,
        };
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
          pushUndo: true,
          logs: [`SPLINECV: Created NURBS CV spline (${state.points.length} control vertices).`],
        };
      }
      return null;

    case 'SUPERHATCH': {
      const boundaryId = state.entityIds?.[0];
      const boundary = doc.entities.find((e) => e.id === boundaryId);
      const loops = boundary ? entityToClosedLoops(boundary) : null;
      if (!loops) return { nextState: null, logs: ['SUPERHATCH: Boundary no longer valid.'] };

      if (state.step === 0) {
        const requested = rawInput.trim() || state.mode || Object.keys(doc.blocks)[0];
        const matchedName = Object.keys(doc.blocks).find((k) => k.toUpperCase() === requested.toUpperCase());
        if (!matchedName) {
          return { nextState: state, logs: [`SUPERHATCH: Block "${requested}" not found. Available: ${Object.keys(doc.blocks).join(', ')}`] };
        }
        return {
          nextState: {
            ...state,
            step: 1,
            mode: matchedName,
            prompt: `SUPERHATCH (${matchedName}): Enter grid spacing in drawing units (default 60):`,
            options: [
              { label: '40', keyword: '40' },
              { label: '60', keyword: '60' },
              { label: '100', keyword: '100' },
            ],
          },
        };
      }

      const spacing = rawInput.trim() === '' ? 60 : Number(rawInput.trim());
      if (!Number.isFinite(spacing) || spacing <= 0) {
        return { nextState: state, logs: ['SUPERHATCH: Enter a positive numeric spacing.'] };
      }
      const blkName = state.mode || Object.keys(doc.blocks)[0];
      const inserts = createSuperHatchPattern(doc, loops[0], blkName, spacing).map((ins) => ({
        ...ins,
        clipPolygon: loops[0].map((p) => ({ x: p.x, y: p.y })),
      }));
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...inserts] }),
        pushUndo: true,
        logs: [`SUPERHATCH: Tiled block "${blkName}" (${inserts.length} clipped instances, spacing=${spacing}).`],
      };
    }

    case 'LASSO':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === 'WINDOW' || kw === 'W') {
        return {
          nextState: {
            ...state,
            mode: 'window',
            prompt: `LASSO (Window · ${state.points.length} pts): Click vertices or Enter to apply:`,
          },
        };
      }
      if (kw === 'CROSSING' || kw === 'C') {
        return {
          nextState: {
            ...state,
            mode: 'crossing',
            prompt: `LASSO (Crossing · ${state.points.length} pts): Click vertices or Enter to apply:`,
          },
        };
      }
      if (kw === '' || kw === 'DONE') {
        if (state.points.length < 3) return { nextState: null, logs: ['LASSO: Need at least 3 points.'] };
        const isCrossing = state.mode !== 'window';
        const sel = selectEntitiesByLasso(doc, state.points, isCrossing);
        return { nextState: null, selection: sel, logs: [`LASSO (${isCrossing ? 'Crossing' : 'Window'}): Selected ${sel.size} object(s).`] };
      }
      return null;

    case 'FENCE':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === '' || kw === 'DONE') {
        if (state.points.length < 2) return { nextState: null, logs: ['FENCE: Need at least 2 points.'] };
        const sel = selectEntitiesByFence(doc, state.points);
        return { nextState: null, selection: sel, logs: [`FENCE: Selected ${sel.size} object(s) crossed by fence.`] };
      }
      return null;

    default:
      return null;
  }
}

export function tryComputeV3Preview(
  state: ActiveCommandState,
  cursor: Point2D,
  doc: CadDocument,
): CommandPreview | null {
  if (state.name === 'SKETCH' && state.points.length >= 1) {
    return {
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'polyline',
          vertices: [...state.points, cursor].map((p) => ({ x: p.x, y: p.y })),
          closed: false,
        },
      ],
      rubberBands: [],
    };
  }
  if (state.name === 'SPLINECV' && state.points.length >= 1) {
    return {
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'spline',
          points: [...state.points, cursor],
          closed: false,
          mode: 'cv',
          degree: 3,
        },
      ],
      rubberBands: [{ p1: state.points[state.points.length - 1], p2: cursor, dashed: true }],
    };
  }
  if (state.name === 'HELIX' && state.step === 2 && state.points.length >= 1) {
    const r1 = state.numbers?.[0] ?? 10;
    const r2 = Math.max(1, dist(state.points[0], cursor));
    const pts = generateHelix2D(state.points[0], r1, r2, 3, true, 24);
    return {
      entities: [{ ...makeBaseProps(doc), type: 'polyline', vertices: pts.map((p) => ({ x: p.x, y: p.y })), closed: false }],
      rubberBands: [{ p1: state.points[0], p2: cursor, dashed: true }],
    };
  }
  if ((state.name === 'XCLIP' || state.name === 'IMAGECLIP') && state.step === 1 && state.points.length === 1) {
    const p1 = state.points[0];
    return {
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'polyline',
          vertices: [p1, { x: cursor.x, y: p1.y }, cursor, { x: p1.x, y: cursor.y }],
          closed: true,
        },
      ],
      rubberBands: [],
    };
  }
  if ((state.name === 'LASSO' || state.name === 'FENCE') && state.points.length >= 1) {
    const pts = [...state.points, cursor];
    const bands = [];
    for (let i = 0; i < pts.length - 1; i++) {
      bands.push({ p1: pts[i], p2: pts[i + 1], color: state.name === 'FENCE' ? '#f59e0b' : '#4ade80', dashed: true });
    }
    return { entities: [], rubberBands: bands };
  }
  return null;
}
