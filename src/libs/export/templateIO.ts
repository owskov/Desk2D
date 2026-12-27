import { withModelSizes } from '@core/paperHeight';
import { CadDocument, createBlankDocument } from '@core/index';
import { writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { deserializeProject } from './projectIO';

/**
 * Drawing templates.
 *
 * - `.dwt` is a REAL CAD template: a binary DWG file (same shared DWG writer as DWGOUT/WBLOCK) that
 *   holds drawing settings and reusable definitions without model geometry.
 * - `.f2dt` is the Desk2D template: JSON that additionally keeps sheets (layouts incl. title block
 *   paper graphics and viewports), pen tables (CTB/STB), layer states, UCS and app settings —
 *   with full Desk2D fidelity.
 *
 * Opening either one creates a NEW untitled drawing based on the template.
 */

const TEMPLATE_FORMAT = 'Desk2D-Template';
/** Legacy format id written by older builds as JSON inside `.dwt` files — still accepted on open. */
const LEGACY_TEMPLATE_FORMAT = 'Free2dCad-Template';

export const DESK2D_TEMPLATE_EXTENSION = '.f2dt';

/** The template document: everything except model geometry and review/trace state. */
export function buildTemplateDocument(doc: CadDocument): CadDocument {
  return {
    ...withModelSizes(doc),
    entities: [],
    groups: {},
    constraints: [],
    traces: [],
    activeTraceId: null,
    activeSpace: 'model',
    modifiedAt: new Date().toISOString(),
  };
}

/** Desk2D `.f2dt` template (JSON with sheets, pen tables & layer states). */
export function serializeTemplate(doc: CadDocument, templateName?: string): string {
  return JSON.stringify(
    { format: TEMPLATE_FORMAT, schemaVersion: 1, templateName: templateName ?? doc.name, document: buildTemplateDocument(doc) },
    null,
    2,
  );
}

/** Real `.dwt` template bytes: a binary DWG written by the shared DWG writer. */
export function serializeTemplateDwt(doc: CadDocument): Uint8Array {
  return exportTemplateDwt(doc).bytes;
}

export function exportTemplateDwt(doc: CadDocument) {
  return writeDwgR2000WithReport(buildTemplateDocument(doc));
}

/** Six-byte DWG version magic ("AC1004", "AC1015" …) or null when the bytes are not a DWG. */
export function readDwgVersionMagic(bytes: Uint8Array): string | null {
  if (bytes.length < 6) return null;
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
  return /^AC10\d\d$/.test(magic) ? magic : null;
}

export function deserializeTemplate(jsonText: string, newDrawingName = 'Drawing1'): CadDocument {
  const raw = JSON.parse(jsonText);
  if ((raw?.format !== TEMPLATE_FORMAT && raw?.format !== LEGACY_TEMPLATE_FORMAT) || !raw.document || typeof raw.document !== 'object') {
    throw new Error('Invalid Desk2D template file (.f2dt / legacy JSON .dwt).');
  }
  // Reuse project loading so missing fields get the same defaults
  const doc = deserializeProject(JSON.stringify({ document: { ...raw.document, entities: [] } }), newDrawingName);
  return instantiateTemplateDocument(doc, newDrawingName);
}

/** Turn a loaded template (from `.f2dt` or a binary `.dwt`) into a fresh untitled drawing. */
export function instantiateTemplateDocument(templateDoc: CadDocument, newDrawingName = 'Drawing1'): CadDocument {
  const fresh = createBlankDocument(newDrawingName);
  const currentLayer = templateDoc.layers.some((l) => l.name === templateDoc.currentLayer)
    ? templateDoc.currentLayer
    : templateDoc.layers[0]?.name ?? fresh.currentLayer;
  return {
    ...templateDoc,
    entities: [],
    id: fresh.id,
    name: newDrawingName,
    currentLayer,
    createdAt: fresh.createdAt,
    modifiedAt: fresh.modifiedAt,
  };
}
