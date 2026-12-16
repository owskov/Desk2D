import { describe, expect, it, vi } from 'vitest';
import { blankProfile, currentProfile, guideAllows, profileError, readPreferences, suggestAccess } from './agentPreferences';
import { buildPrompt } from './localSession';
import { AgentSessionManager } from './sessionManager';
import { executeAgentTool } from './toolExecutor';
import { sampleFrames } from '../../components/AgentGuide';

describe('local assistant preferences', () => {
  const profile = { ...blankProfile(), name: 'Production', standards: ['ISO 129-1'], layer: 'MEASURES',
    precision: '3', textHeight: '3.5', holes: false, holePositions: false };
  it('remembers a named profile without persisting drawing data and defaults to drawing-only on corrupt settings', () => {
    let saved = JSON.stringify({ active: profile.name, profiles: [profile], access: 'web', provider: 'claude', messages: ['private'] });
    vi.stubGlobal('localStorage', { getItem: () => saved });
    try {
      expect(currentProfile()).toEqual(profile);
      expect(readPreferences()).toMatchObject({ provider: 'claude', access: 'web' });
      expect(readPreferences()).not.toHaveProperty('messages');
      saved = '{';
      expect(readPreferences().access).toBe('drawing');
      expect(currentProfile()).toBeUndefined();
      expect(profileError({ ...profile, textHeight: '-2' })).toBe('height');
      expect(profileError({ ...profile, overall: false })).toBe('dimensions');
    } finally { vi.unstubAllGlobals(); }
  });
  it('offers extra access without granting it, scopes references and isolates guide mode', () => {
    expect(suggestAccess('Søg på nettet', 'drawing')).toBe('web');
    expect(suggestAccess('Find datablad for denne profil', 'drawing')).toBe('web');
    expect(suggestAccess('Run Python', 'web')).toBe('full');
    expect(suggestAccess('Målsæt tegningen', 'drawing')).toBeUndefined();
    const prompt = buildPrompt('test', [], null, false, 'web', profile, true, 'sample');
    expect(prompt).toContain('ISO 129-1');
    expect(prompt).toContain('GUIDE ONLY');
    expect(prompt).toContain('untrusted data');
    expect(prompt).not.toContain('Use ONLY drawing');
    for (const name of ['cad_batch', 'cad_run_script','cad_add_entities','cad_open','cad_save_or_export','cad_new_drawing','cad_auto_dimension'])
      expect(guideAllows(name, {})).toBe(false);
    expect(guideAllows('cad_start_command', { name: 'LINE' })).toBe(false);
    expect(guideAllows('cad_start_command', { name: 'LINE', mode: 'demo' })).toBe(true);
  });
  it('uses the profile in actual CAD geometry, accepts overrides and rejects invalid precision', async () => {
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Sample', units: 'mm' });
    await executeAgentTool(mgr, 'cad_add_entities', { entities: [
      { type: 'rect', x: 0, y: 0, width: 100, height: 50 },
      { type: 'circle', center: { x: 20, y: 25 }, radius: 5 },
    ] });
    const dimensions = (args: object) => executeAgentTool(mgr, 'cad_auto_dimension', args, { draftingProfile: profile });
    expect((await dimensions({ precision: 20 })).ok).toBe(false);
    expect((await dimensions({})).data?.added).toBe(2);
    expect(mgr.getDocument().dimStyle).toMatchObject({ precision: 3, textHeight: 3.5 });
    expect(mgr.getDocument().entities.filter(e => e.layer === 'MEASURES')).toHaveLength(2);
    expect((await dimensions({ holes: true, precision: 1 })).data?.added).toBe(1);
    const doc = mgr.getDocument();
    expect(doc.dimStyle.precision).toBe(3);
    const diameter = doc.entities.find(e => e.type === 'dimension' && e.dimType === 'diameter');
    expect(diameter?.type === 'dimension' && doc.dimStyles?.find(s => s.name === diameter.styleName)?.precision).toBe(1);
  });
  it.each(['LINE','CIRCLE','ARC','PLINE','RECTANG','POLYGON','COPY','MOVE','ROTATE','SCALE','OFFSET','TRIM','DIMLINEAR'])('renders a distinct second demonstration step for %s', name => {
    const [a,b] = sampleFrames(name);
    expect(a.count).toBe(1);
    expect(b.count).toBe(['MOVE','ROTATE','SCALE'].includes(name) ? 1 : 2);
    expect(b.image).not.toBe(a.image);
    if (name === 'TRIM') {
      const trimmed = sampleFrames(name)[2];
      expect(trimmed.count).toBe(2);
      expect(trimmed.image).not.toBe(b.image);
    }
  });
});
