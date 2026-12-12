import type { Provider } from './localSession';

export type Access = 'drawing' | 'web' | 'full';
export const levels: Access[] = ['drawing', 'web', 'full'];
export const standards = ['DS/EN ISO 129-1', 'ISO 129-1', 'ISO 1101', 'ISO 5459', 'ISO 2768-1', 'ASME Y14.5'];
export interface DraftProfile {
  name: string;
  standards: string[];
  references: string;
  units: 'drawing' | 'mm' | 'cm' | 'm' | 'in' | 'ft';
  layer: string;
  textHeight: string;
  precision: string;
  overall: boolean;
  holes: boolean;
  holePositions: boolean;
  centerMarks?: boolean;
  symmetryAxes?: boolean;
  strategy?: 'auto' | 'baseline' | 'chain';
  instructions: string;
}
export function blankProfile(): DraftProfile {
  return { name: '', standards: [], references: '', units: 'drawing', layer: '', textHeight: '', precision: '',
    overall: true, holes: true, holePositions: true, centerMarks: true, symmetryAxes: true, strategy: 'auto', instructions: '' };
}
export const playbackModes = ['instant', 'live', 'demo', 'silent'] as const;
export type PlaybackMode = typeof playbackModes[number];
export interface AgentPreferences {
  playback?: PlaybackMode;
  follow?: boolean;
  access: Access;
  provider: Provider;
  models: Partial<Record<Provider, { model: string; effort: string }>>;
  profiles: DraftProfile[];
  active: string;
}
export const PREFERENCE_KEY = 'desk2d.localAssistant.v1';
export function profileError(p: DraftProfile) {
  if (!p.name.trim()) return 'name';
  if (!p.overall && !p.holes && !p.holePositions) return 'dimensions';
  if (p.textHeight && (!/^\d*\.?\d+$/.test(p.textHeight) || !(+p.textHeight > 0 && +p.textHeight <= 10000))) return 'height';
  if (/[/\\:*?"<>|\x00-\x1f]/.test(p.layer) || ['constructor', 'prototype', '__proto__'].includes(p.layer.trim())) return 'layer';
  return '';
}
function parseProfile(value: unknown): DraftProfile[] {
  if (!value || typeof value !== 'object') return [];
  const x = value as Record<string, unknown>;
  const str = (key: string, n: number) => typeof x[key] === 'string' ? x[key].slice(0, n) : '';
  const p: DraftProfile = {
    name: str('name', 64).trim(), layer: str('layer', 80).trim(), textHeight: str('textHeight', 16),
    references: str('references', 600), instructions: str('instructions', 2000),
    units: typeof x.units === 'string' && ['mm','cm','m','in','ft'].includes(x.units) ? x.units as DraftProfile['units'] : 'drawing',
    precision: /^[0-8]$/.test(str('precision', 2)) ? str('precision', 1) : '',
    standards: standards.filter(s => Array.isArray(x.standards) && x.standards.includes(s)),
    overall: x.overall !== false, holes: x.holes !== false, holePositions: x.holePositions !== false,
    centerMarks: x.centerMarks !== false, symmetryAxes: x.symmetryAxes !== false,
    strategy: x.strategy === 'baseline' || x.strategy === 'chain' ? x.strategy : 'auto',
  };
  return profileError(p) ? [] : [p];
}
export function readPreferences(): AgentPreferences {
  const prefs: AgentPreferences = { provider: 'codex', access: 'drawing', models: {}, profiles: [], active: '' };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFERENCE_KEY) || '{}');
    if (raw?.provider === 'claude' || raw?.provider === 'antigravity') prefs.provider = raw.provider;
    if (playbackModes.includes(raw?.playback)) prefs.playback = raw.playback;
    if (typeof raw?.follow === 'boolean') prefs.follow = raw.follow;
    if (levels.includes(raw?.access)) prefs.access = raw.access;
    for (const id of ['codex', 'claude', 'antigravity'] as const) {
      const pair = raw?.models?.[id];
      if (typeof pair?.model === 'string') prefs.models[id] = {
        model: pair.model.slice(0,100), effort: ['low','medium','high','xhigh'].includes(pair.effort) ? pair.effort : '',
      };
    }
    if (Array.isArray(raw?.profiles)) prefs.profiles = raw.profiles.slice(0,40).flatMap(parseProfile);
    if (prefs.profiles.some(p => p.name === raw?.active)) prefs.active = raw.active;
  } catch { /* No persistent storage or unreadable preferences. */ }
  return prefs;
}
export function currentProfile(prefs = readPreferences()) {
  return prefs.profiles.find(p => p.name === prefs.active);
}
export function dimensionDefaults(p: DraftProfile) {
  return { overall: p.overall, holes: p.holes, holePositions: p.holePositions, strategy: p.strategy ?? 'auto',
    ...(p.centerMarks === false ? { centerMarks: false } : {}), ...(p.symmetryAxes === false ? { symmetryAxes: false } : {}),
    ...(p.layer ? { layer: p.layer } : {}), ...(p.textHeight ? { textHeight: Number(p.textHeight) } : {}),
    ...(p.precision ? { precision: Number(p.precision) } : {}) };
}
export function suggestAccess(text: string, current: Access): Access | undefined {
  if (current === 'full') return;
  if (/\b(powershell|python|terminal|bash|shell|excel|external mcp|ekstern mcp)\b/i.test(text)) return 'full';
  if (current === 'drawing' && /https?:\/\/|\b(web|online|nettet|internet(?:tet)?|google|websearch|websøgning|hjemmeside|søg efter|find(?: det)? datablad|look up|search for|latest standard|(?:gældende|nyeste) (?:norm|standard)(?:er)?)\b/i.test(text)) return 'web';
}
export const guidanceTools = new Set(['cad_commands', 'cad_get_ui_context', 'cad_inspect_summary', 'cad_query_entities', 'cad_render_preview', 'cad_start_command']);
export function guideAllows(name: string, args: unknown) {
  if (!guidanceTools.has(name)) return false;
  const mode = (args as { mode?: unknown } | null)?.mode;
  return name !== 'cad_start_command' || mode === 'point' || mode === 'prepare' || mode === 'demo';
}
