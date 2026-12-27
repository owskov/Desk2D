/**
 * laserclean-rester-01 (A5, finde-ux-20261225-2020 K3): a notes layer in any of the 13 app languages (NOTITIES,
 * NOTIZEN, UWAGI …) is set to Ignore in Illustrator → Laser and taken out by LASERCLEAN, the same as NOTES — so
 * drawing notes and the guide lines on that layer are never engraved into the plate. Synthetic drawings only.
 */
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { classifyLayerAutoRole, layerRoleByName } from './layerRoles';
import { getAiLaserPreset } from './aiToLaser';
import { prepareAiForLaserWithText } from './aiLaserText';
import { cleanDocumentForLaser, getDefaultLaserProfile, parseDxfForLaser } from './laserCleanup';
import { buildDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

/** What a fabricator calls the notes layer in each app language (as typed, with and without accents). */
const NOTE_LAYERS: Record<string, string[]> = {
  en: ['NOTES', 'Note'],
  da: ['NOTER', 'Notater', 'BEMÆRKNINGER'],
  de: ['NOTIZEN', 'Hinweise', 'ANMERKUNGEN'],
  sv: ['ANTECKNINGAR', 'Noteringar'],
  no: ['NOTATER', 'Merknader'],
  nl: ['NOTITIES', 'Opmerkingen', 'AANTEKENINGEN'],
  fr: ['NOTES', 'Remarques', 'ANNOTATIONS'],
  es: ['NOTAS', 'Anotación'],
  it: ['NOTE', 'Annotazioni'],
  pt: ['NOTAS', 'Observações', 'OBSERVACOES'],
  pl: ['UWAGI', 'Notatki'],
  tr: ['NOTLAR', 'Açıklamalar', 'ACIKLAMALAR'],
  zh: ['备注', '说明', '注释'],
};

/** A 100 × 60 plate on KONTUR, and a title text plus two guide lines on the notes layer. */
const plateWithNotes = (layer: string) =>
  buildDxf({
    layers: [{ name: 'KONTUR' }, { name: layer, color: 3 }],
    entities: [
      { t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] },
      { t: 'TEXT', layer, p: [5, 70], h: 5, text: 'PLATE 2 MM' },
      { t: 'LINE', layer, a: [0, 66], b: [100, 66] },
      { t: 'LINE', layer, a: [50, 62], b: [50, 80] },
    ],
  });

describe('notes layers in all 13 app languages are ignored, like NOTES', () => {
  it('covers every app language', () => {
    expect(Object.keys(NOTE_LAYERS).sort()).toEqual(['da', 'de', 'en', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh']);
  });

  for (const [lang, names] of Object.entries(NOTE_LAYERS)) {
    it(`${lang}: ${names.join(', ')} → Ignore by name, in Illustrator → Laser and in LASERCLEAN`, () => {
      for (const name of names) {
        expect(classifyLayerAutoRole(name, true, undefined, false, {}), name).toBe('ignore');
        expect(layerRoleByName(name), name).toEqual({ role: 'ignore', byName: true });
        // Even with a green (engraving) colour, the name decides.
        expect(classifyLayerAutoRole(name, true, '#00c000', false, {}), name).toBe('ignore');

        const ai = prepareAiForLaserWithText(parseDxf(plateWithNotes(name), 'notes.dxf'), getAiLaserPreset('auto'), null, 'en');
        expect(ai.layers.find((l) => l.name === name)?.effectiveRole, name).toBe('ignore');
        expect(ai.stats.engraveCount, name).toBe(0);
        expect(ai.stats.cutCount, name).toBe(1);

        const lc = cleanDocumentForLaser(parseDxfForLaser(plateWithNotes(name), 'notes.dxf').doc, getDefaultLaserProfile());
        expect(lc.engraveItems, name).toHaveLength(0);
        expect(lc.kept, name).toHaveLength(1);
        expect(lc.closedContours, name).toBe(1);
      }
    });
  }
});
