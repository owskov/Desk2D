/// <reference lib="webworker" />
import type { CadDocument } from './types';
import { compareDrawings } from './analysisOps';
import { runGeometryDoctor, type GeometryDoctorOptions } from './v4ModifyOps';
import { nestParts2D, type NestOptions } from '@cam/index';
import { runSandboxedJsPlugin, type JsPluginOptions } from '@scripting/index';

export type CadWorkerRequest =
  | { id: number; kind: 'geomDoctor'; doc: CadDocument; options?: GeometryDoctorOptions }
  | { id: number; kind: 'compare'; docA: CadDocument; docB: CadDocument; tol?: number }
  | { id: number; kind: 'nest'; doc: CadDocument; entityIds: string[]; options: NestOptions }
  | { id: number; kind: 'plugin'; doc: CadDocument; sourceCode: string; options?: JsPluginOptions };

export type CadWorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

self.onmessage = (ev: MessageEvent<CadWorkerRequest>) => {
  const msg = ev.data;
  try {
    let result: unknown;
    if (msg.kind === 'geomDoctor') {
      result = runGeometryDoctor(msg.doc, msg.options);
    } else if (msg.kind === 'compare') {
      result = compareDrawings(msg.docA, msg.docB, msg.tol);
    } else if (msg.kind === 'nest') {
      result = nestParts2D(msg.doc, msg.entityIds, msg.options);
    } else if (msg.kind === 'plugin') {
      result = runSandboxedJsPlugin(msg.sourceCode, msg.doc, msg.options);
    } else {
      throw new Error('Unknown CAD worker task kind');
    }
    self.postMessage({ id: msg.id, ok: true, result } satisfies CadWorkerResponse);
  } catch (err) {
    self.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies CadWorkerResponse);
  }
};
