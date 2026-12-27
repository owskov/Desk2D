/**
 * graveringsramme-konflikt-01: is this drawing prepared for laser by Laser Studio (AILASER)? Then the Ribbon's
 * Export DXF (an ordinary drawing file) points to the laser file in one short line. Kept light: the app loads it
 * without the laser engine, so the layer names and pens are repeated here (a test keeps them equal to
 * `AI_LASER_LAYER_STYLES`).
 */
import { layerColorAci, type CadDocument } from '@core/index';

/** The name of the Ribbon button that opens Laser Studio (AILASER), as the Ribbon shows it. */
export const LASER_STUDIO_LABEL = 'Illustrator → Laser';

/** The layers Laser Studio writes and their pens (CUT red, SCORE blue, ENGRAVE green). */
export const LASER_PREPARED_LAYERS: Readonly<Record<string, number>> = Object.freeze({ CUT: 1, SCORE: 5, ENGRAVE: 3 });

/** True when the drawing has objects on a CUT, SCORE or ENGRAVE layer with the colour Laser Studio gives it. */
export function isLaserPreparedDoc(doc: Pick<CadDocument, 'layers' | 'entities'>): boolean {
  const styled = new Set(
    doc.layers.filter((l) => LASER_PREPARED_LAYERS[l.name] !== undefined && layerColorAci(l) === LASER_PREPARED_LAYERS[l.name]).map((l) => l.name),
  );
  return styled.size > 0 && doc.entities.some((e) => styled.has(e.layer));
}
