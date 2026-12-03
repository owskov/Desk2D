import { pt } from '@geom/index';
import {
  auditAndRecoverDocument,
  CadDocument,
  CadEntity,
  createId,
  diagnoseHatchBoundaryLeaks,
  enforcePure2DDocument,
  makeBaseProps,
  purgeDocument,
  selectZeroLengthEntities,
  TraceOverlay,
} from '@core/index';

/**
 * FR-046: Practical Engineering AI Assistants (v2 / AI Edition — tree-shaken out of clean v1 builds!).
 * Focuses strictly on verifiable, dry-run/previewable drafting productivity rather than black-box Text-to-CAD:
 * 1. Natural-language selection & batch modification with full audit trail.
 * 2. Markup Assist: convert client redline notes into actionable TRACE proposals.
 * 3. Pre-Export Drawing Audit: detect open cut loops, zero-length entities, Z-drift, and overlapping annotations.
 */

export interface NaturalBatchResult {
  matchedIds: string[];
  actionDescription: string;
  applied: boolean;
  doc: CadDocument;
  auditTrail: string[];
}

/**
 * FR-046: Deterministic natural-language selector & batch modifier with dry-run preview and audit trail.
 * Examples:
 * - "select all circles with diameter 6 on layer HOLES and change radius to 3.3"
 * - "select all text and move to layer TEXT"
 * - "delete all zero-length lines"
 * - "change color of layer HIDDEN to #fbbf24"
 */
export function executeNaturalSelectionCommand(
  doc: CadDocument,
  instruction: string,
  dryRun = false,
): NaturalBatchResult {
  const raw = instruction.trim();
  const lower = raw.toLowerCase();
  const auditTrail: string[] = [];

  // Extract optional layer filter ("on layer X" or "in layer X")
  const layerMatch = /(?:on|in)\s+layer\s+([a-z0-9_\-.]+)/i.exec(raw);
  const filterLayer = layerMatch?.[1];

  // Extract entity type filter
  let filterType: CadEntity['type'] | null = null;
  if (/\bcircles?\b|\bholes?\b/.test(lower)) filterType = 'circle';
  else if (/\blines?\b/.test(lower)) filterType = 'line';
  else if (/\bpolylines?\b/.test(lower)) filterType = 'polyline';
  else if (/\barcs?\b/.test(lower)) filterType = 'arc';
  else if (/\bmtext\b/.test(lower)) filterType = 'mtext';
  else if (/\btexts?\b|\blabels?\b/.test(lower)) filterType = 'text';
  else if (/\bdimensions?\b|\bdims?\b/.test(lower)) filterType = 'dimension';
  else if (/\bblocks?\b|\binserts?\b/.test(lower)) filterType = 'insert';

  // Extract optional circle diameter/radius match ("M6", "Ø6", "diameter 6", "radius 3")
  let targetRadiusFilter: number | null = null;
  const diaMatch = /(?:diameter|dia|ø|m)\s*([0-9]+(?:\.[0-9]+)?)/i.exec(raw);
  const radFilterMatch = /(?:with|of)\s+radius\s*([0-9]+(?:\.[0-9]+)?)/i.exec(raw);
  if (radFilterMatch) targetRadiusFilter = Number(radFilterMatch[1]);
  else if (diaMatch) targetRadiusFilter = Number(diaMatch[1]) / 2;

  // Special case: delete zero-length
  if (/zero[-\s]?length/.test(lower)) {
    const zIds = selectZeroLengthEntities(doc);
    auditTrail.push(`Matched ${zIds.length} zero-length entities.`);
    if (dryRun || !/\b(?:delete|remove|erase|clean)\b/.test(lower)) {
      return { matchedIds: zIds, actionDescription: `Select ${zIds.length} zero-length entities`, applied: false, doc, auditTrail };
    }
    const zSet = new Set(zIds);
    const nextDoc = { ...doc, entities: doc.entities.filter((e) => !zSet.has(e.id)) };
    auditTrail.push(`Removed ${zIds.length} zero-length entities.`);
    return { matchedIds: zIds, actionDescription: `Deleted ${zIds.length} zero-length entities`, applied: true, doc: nextDoc, auditTrail };
  }

  // Special case: purge unused layers/blocks
  if (/\bpurge\b|\bclean\s+unused\b/.test(lower)) {
    if (dryRun) {
      return { matchedIds: [], actionDescription: 'Dry-run: purge unused layers and blocks', applied: false, doc, auditTrail: ['Dry-run purge scheduled.'] };
    }
    const p = purgeDocument(doc);
    auditTrail.push(`Purged ${p.removedLayers.length} layer(s) and ${p.removedBlocks.length} block(s).`);
    return { matchedIds: [], actionDescription: auditTrail[0], applied: true, doc: p.doc, auditTrail };
  }

  // Match entities
  const matched = doc.entities.filter((e) => {
    if (filterType && e.type !== filterType) return false;
    if (filterLayer && e.layer.toLowerCase() !== filterLayer.toLowerCase()) return false;
    if (targetRadiusFilter !== null && e.type === 'circle' && Math.abs(e.radius - targetRadiusFilter) > 0.05) {
      return false;
    }
    return true;
  });
  const matchedIds = matched.map((e) => e.id);
  const idSet = new Set(matchedIds);
  auditTrail.push(`Matched ${matchedIds.length} entity/entities.`);

  // Check modification verbs
  const newRadMatch = /(?:change|set)\s+radius\s+to\s+([0-9]+(?:\.[0-9]+)?)/i.exec(raw);
  const newDiaMatch = /(?:change|set)\s+diameter\s+to\s+([0-9]+(?:\.[0-9]+)?)/i.exec(raw);
  const moveLayerMatch = /move\s+(?:them\s+|all\s+\w+\s+)?to\s+layer\s+([a-z0-9_\-.]+)/i.exec(raw);
  const colorMatch = /(?:change|set)\s+color\s+(?:of\s+.*?\s+)?to\s+(#[0-9a-f]{3,6}|[a-z]+)/i.exec(raw);
  const isDelete = /\b(?:delete|erase|remove)\b/.test(lower);

  if (dryRun) {
    return {
      matchedIds,
      actionDescription: `Dry-run preview: ${matchedIds.length} entity/entities matched for "${raw}"`,
      applied: false,
      doc,
      auditTrail,
    };
  }

  let nextDoc = doc;
  let actionDescription = `Selected ${matchedIds.length} entity/entities`;
  let applied = false;

  if (newRadMatch || newDiaMatch) {
    const newR = newRadMatch ? Number(newRadMatch[1]) : Number(newDiaMatch![1]) / 2;
    if (newR > 0) {
      nextDoc = {
        ...doc,
        entities: doc.entities.map((e) => (idSet.has(e.id) && e.type === 'circle' ? { ...e, radius: newR } : e)),
      };
      applied = true;
      actionDescription = `Updated radius to ${newR} on ${matchedIds.length} circle(s)`;
      auditTrail.push(actionDescription);
    }
  } else if (moveLayerMatch) {
    const dstLayer = moveLayerMatch[1];
    nextDoc = {
      ...doc,
      entities: doc.entities.map((e) => (idSet.has(e.id) ? { ...e, layer: dstLayer } : e)),
    };
    applied = true;
    actionDescription = `Moved ${matchedIds.length} entity/entities to layer ${dstLayer}`;
    auditTrail.push(actionDescription);
  } else if (colorMatch) {
    const nextColor = colorMatch[1];
    nextDoc = {
      ...doc,
      entities: doc.entities.map((e) => (idSet.has(e.id) ? { ...e, color: nextColor } : e)),
    };
    applied = true;
    actionDescription = `Changed color to ${nextColor} on ${matchedIds.length} entity/entities`;
    auditTrail.push(actionDescription);
  } else if (isDelete) {
    nextDoc = {
      ...doc,
      entities: doc.entities.filter((e) => !idSet.has(e.id)),
    };
    applied = true;
    actionDescription = `Deleted ${matchedIds.length} entity/entities`;
    auditTrail.push(actionDescription);
  }

  return { matchedIds, actionDescription, applied, doc: nextDoc, auditTrail };
}

/**
 * FR-046: Markup Assist — convert external review redline items into a non-destructive TRACE proposal overlay.
 */
export function buildMarkupAssistTrace(
  doc: CadDocument,
  redlineItems: Array<{ x: number; y: number; comment: string }>,
  reviewer = 'Markup Assist',
): { doc: CadDocument; trace: TraceOverlay; proposals: string[] } {
  const base = makeBaseProps(doc);
  const proposals: string[] = [];
  const ents: CadEntity[] = [];

  for (const item of redlineItems) {
    const clean = item.comment.trim();
    if (!clean) continue;
    proposals.push(`@(${item.x.toFixed(1)}, ${item.y.toFixed(1)}): ${clean}`);
    ents.push(
      {
        ...base,
        id: createId(),
        color: '#f43f5e',
        type: 'circle',
        center: pt(item.x, item.y),
        radius: Math.max(8, (doc.settings.textHeight || 10) * 1.2),
      },
      {
        ...base,
        id: createId(),
        color: '#facc15',
        type: 'text',
        position: pt(item.x + 12, item.y + 4),
        text: `[REVIEW] ${clean}`,
        height: doc.settings.textHeight || 10,
        rotation: 0,
        align: 'left',
      },
    );
  }

  const trace: TraceOverlay = {
    id: createId(),
    name: `Markup Proposals (${proposals.length})`,
    author: reviewer,
    createdAt: new Date().toISOString(),
    visible: true,
    entities: ents,
  };

  return {
    doc: { ...doc, traces: [...(doc.traces ?? []), trace], activeTraceId: trace.id },
    trace,
    proposals,
  };
}

export interface PreExportAuditFinding {
  severity: 'error' | 'warning' | 'info';
  category: 'integrity' | 'cnc-loops' | 'z-drift' | 'annotations' | 'layers';
  message: string;
}

export interface PreExportAuditReport {
  passed: boolean;
  findings: PreExportAuditFinding[];
  summary: string;
}

/**
 * FR-046: Comprehensive pre-export drawing audit catching manufacturing & documentation mistakes before release.
 */
export function runPreExportDrawingAudit(doc: CadDocument): PreExportAuditReport {
  const findings: PreExportAuditFinding[] = [];

  const integrity = auditAndRecoverDocument(doc, false);
  for (const issue of integrity.issues) {
    findings.push({ severity: 'error', category: 'integrity', message: issue });
  }

  const zCheck = enforcePure2DDocument(doc);
  if (zCheck.zValuesFound > 0) {
    findings.push({
      severity: 'warning',
      category: 'z-drift',
      message: `Detected ${zCheck.zValuesFound} non-zero Z coordinate(s); run FLATTEN / PURE2D before export.`,
    });
  }

  const leaks = diagnoseHatchBoundaryLeaks(doc, 1e-3);
  if (leaks.length > 0) {
    findings.push({
      severity: 'warning',
      category: 'cnc-loops',
      message: `Found ${leaks.length} open/unconnected endpoint(s); run GEOMDOCTOR before laser/CNC export.`,
    });
  }

  // Check overlapping dimensions
  const dims = doc.entities.filter((e) => e.type === 'dimension');
  let dimOverlaps = 0;
  for (let i = 0; i < dims.length; i++) {
    for (let j = i + 1; j < dims.length; j++) {
      const a = dims[i];
      const b = dims[j];
      if (a.type === 'dimension' && b.type === 'dimension') {
        if (Math.hypot(a.textPos.x - b.textPos.x, a.textPos.y - b.textPos.y) < doc.dimStyle.textHeight * 1.5) {
          dimOverlaps++;
        }
      }
    }
  }
  if (dimOverlaps > 0) {
    findings.push({
      severity: 'warning',
      category: 'annotations',
      message: `Detected ${dimOverlaps} overlapping dimension label pair(s); run DIMAUTOSPACE.`,
    });
  }

  const noPrintLayers = new Set(doc.layers.filter((l) => !l.printable).map((l) => l.name));
  const nonPrintableCount = doc.entities.filter((e) => noPrintLayers.has(e.layer)).length;
  if (nonPrintableCount > 0) {
    findings.push({
      severity: 'info',
      category: 'layers',
      message: `${nonPrintableCount} entity/entities reside on non-printable layers (e.g. DEFPOINTS).`,
    });
  }

  const errors = findings.filter((f) => f.severity === 'error').length;
  const warnings = findings.filter((f) => f.severity === 'warning').length;
  return {
    passed: errors === 0,
    findings,
    summary: `Pre-Export Audit: ${errors} error(s), ${warnings} warning(s), ${findings.length - errors - warnings} info.`,
  };
}
