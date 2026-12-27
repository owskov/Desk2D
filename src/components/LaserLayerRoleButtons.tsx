/**
 * Cut, Engrave or Leave out for one layer, in one click: the choice Laser Clean (LASERCLEAN) and Laser Studio
 * (AILASER) give for a layer, and for a layer whose name they do not know (laser-lagnavne-01, ailaser-ukendt-lag-01).
 */
import React from 'react';
import type { LaserLayerChoice } from '../libs/laser/laserCleanup';
import { LC_STUDIO, laserLayerRoleText, lcText } from '../libs/laser/laserCleanText';
import type { LaserLayerRoleView } from '../libs/laser/laserLayerPlanView';
import { useUiI18n } from './UiLanguageContext';

export function LayerRoleButtons({
  name,
  layerKey,
  role,
  choose,
}: {
  name: string;
  layerKey: string;
  role: LaserLayerRoleView;
  choose: (key: string, role: LaserLayerChoice | 'remove') => void;
}) {
  const { lang } = useUiI18n();
  return (
    <span className="bfs-seg" role="group" aria-label={lcText(LC_STUDIO.planRoleAria, lang, { name })}>
      {(['cut', 'engrave', 'remove'] as const).map((r) => (
        <button
          key={r}
          type="button"
          className={`bfs-seg-btn ${role === r ? 'active' : ''}`}
          aria-pressed={role === r}
          data-testid={`laser-plan-role-${r}`}
          onClick={() => choose(layerKey, r)}
        >
          {laserLayerRoleText(r, lang)}
        </button>
      ))}
    </span>
  );
}
