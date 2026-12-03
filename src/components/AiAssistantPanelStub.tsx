import React from 'react';
import type { CadDocument } from '@core/index';

export interface ApplyAgentDocumentRequest {
  source: 'ai' | 'bridge';
  tabId: string;
  baseRevision: number | null;
  baseDoc?: CadDocument;
  nextDoc: CadDocument;
  logSummary: string;
  commitId?: string;
  adoptRemoteLayer?: boolean;
}

export interface ApplyAgentDocumentResult {
  applied: boolean;
  reason?: string;
  committedRevision?: number;
}

/**
 * Zero-dependency tree-shake stub aliased in place of `AiAssistantPanel.tsx` when `VITE_ENABLE_AI !== 'true'`.
 * Drops all AI/Voice UI and `src/libs/agent/` from the v1 production bundle while keeping all v2 source & tests intact in git.
 */
export const AiAssistantPanel: React.FC<Record<string, unknown>> = () => null;
