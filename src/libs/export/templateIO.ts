import { CadDocument, createBlankDocument } from '@core/index';
import { deserializeProject } from './projectIO';

/**
 * `.dwt` Drawing Templates: standards (layers, styles, blocks, settings, layouts incl.
 * paper space title block graphics, plot styles, UCS) without any model space content.
 */

const TEMPLATE_FORMAT = 'Free2dCad-Template';

export function serializeTemplate(doc: CadDocument, templateName?: string): string {
  const document: CadDocument = {
    ...doc,
    // Everything below is tied to model geometry
    entities: [],
    groups: {},
    constraints: [],
    traces: [],
    activeTraceId: null,
    activeSpace: 'model',
    modifiedAt: new Date().toISOString(),
  };
  return JSON.stringify(
    { format: TEMPLATE_FORMAT, schemaVersion: 1, templateName: templateName ?? doc.name, document },
    null,
    2,
  );
}

export function deserializeTemplate(jsonText: string, newDrawingName = 'Drawing1'): CadDocument {
  const raw = JSON.parse(jsonText);
  if (raw?.format !== TEMPLATE_FORMAT || !raw.document || typeof raw.document !== 'object') {
    throw new Error('Invalid Free2dCad (.dwt) template file.');
  }
  // Reuse project loading so missing fields get the same defaults
  const doc = deserializeProject(JSON.stringify({ document: { ...raw.document, entities: [] } }), newDrawingName);
  const fresh = createBlankDocument(newDrawingName);
  const currentLayer = doc.layers.some((l) => l.name === doc.currentLayer) ? doc.currentLayer : doc.layers[0].name;

  return {
    ...doc,
    id: fresh.id,
    name: newDrawingName,
    currentLayer,
    createdAt: fresh.createdAt,
    modifiedAt: fresh.modifiedAt,
  };
}
