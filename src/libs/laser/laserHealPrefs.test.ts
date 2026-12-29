import { describe, expect, it } from 'vitest';
import { getAiLaserPreset } from './aiToLaser';
import { createLaserHealPlan, setLaserHealKerf, setLaserHealRuleOn, setLaserHealValue } from './laserHeal';
import { laserHealPrefsFromJson, laserHealPrefsToJson } from './laserHealPrefs';

// laser-heal-ux-01: the studio remembers the user's choices on this computer; a broken or old value gives the defaults.
describe('remembered Laser-Heal settings', () => {
  const edited = () => {
    let plan = setLaserHealKerf(createLaserHealPlan(), 0.2);
    plan = setLaserHealRuleOn(plan, 'duplicates', false);
    plan = setLaserHealValue(plan, 'dust', 0.4);
    const options = { ...getAiLaserPreset('auto'), bridgeCount: 1 as const, outputFormat: 'svg' as const, sheetThicknessMm: 3 };
    return { options, plan };
  };

  it('gives back the same choices', () => {
    const { options, plan } = edited();
    const back = laserHealPrefsFromJson(laserHealPrefsToJson(options, plan));
    expect(back?.plan).toEqual(plan);
    expect(back?.options.bridgeCount).toBe(1);
    expect(back?.options.outputFormat).toBe('svg');
  });

  it('does not remember the per-drawing width, layer roles or sheet thickness', () => {
    const { options, plan } = edited();
    const json = laserHealPrefsToJson({ ...options, targetWidthMm: 120, layerRoles: { Logo: 'engrave' } as never }, plan);
    const back = laserHealPrefsFromJson(json);
    expect(back?.options.targetWidthMm).toBeNull();
    expect(back?.options.layerRoles).toEqual({});
    expect(back?.options.sheetThicknessMm).toBeUndefined();
  });

  it.each([
    ['nothing stored', null],
    ['not JSON', '{oops'],
    ['an old version', JSON.stringify({ v: 0, options: {}, plan: {} })],
    ['a newer version', JSON.stringify({ v: 99, options: {}, plan: {} })],
    ['no plan', JSON.stringify({ v: 1, options: {} })],
    ['a kerf out of range', JSON.stringify({ v: 1, options: {}, plan: { ...createLaserHealPlan(), kerfMm: 9 } })],
    ['a value out of range', JSON.stringify({ v: 1, options: {}, plan: { ...createLaserHealPlan(), values: { ...createLaserHealPlan().values, dust: -1 } } })],
    ['a missing tick', JSON.stringify({ v: 1, options: {}, plan: { ...createLaserHealPlan(), on: { dust: true } } })],
    ['an unknown overlap mode', JSON.stringify({ v: 1, options: { mergeOverlappingCuts: 'everything' }, plan: createLaserHealPlan() })],
    ['a text where a number belongs', JSON.stringify({ v: 1, options: { bridgeWidthMm: '3' }, plan: createLaserHealPlan() })],
    ['a bridge count of 3', JSON.stringify({ v: 1, options: { bridgeCount: 3 }, plan: createLaserHealPlan() })],
  ])('gives the defaults for %s', (_label, raw) => {
    expect(laserHealPrefsFromJson(raw)).toBeNull();
  });

  it('fills in a setting that an older save did not have', () => {
    const { plan } = edited();
    const back = laserHealPrefsFromJson(JSON.stringify({ v: 1, options: { bridgeCount: 1 }, plan }));
    expect(back?.options).toEqual({ ...getAiLaserPreset('auto'), bridgeCount: 1 });
  });
});
