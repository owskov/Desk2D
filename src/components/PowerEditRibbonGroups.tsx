import React from 'react';
import {
  getLocalizedPowerEditGroupTitle,
  getLocalizedPowerEditLabel,
  POWER_EDIT_RIBBON_GROUPS,
} from '@core/index';
import { useUiI18n } from './UiLanguageContext';

type RibbonButton = React.ComponentType<{ cmd: string; label: string; icon?: string; describe?: string }>;

/**
 * Power Edit tab (preview group `power_edit_tools`). Rendered from `POWER_EDIT_RIBBON_GROUPS`
 * so every one of the 30 commands has exactly one discoverable button with a full-word label and a
 * plain-language tooltip; columns hold at most 3 compact buttons so group titles stay inside the Ribbon.
 * `extra` adds a button of another Preview group to the last column of a group (e.g. Linked Iso View under
 * Iso Projection in Power Draw), so the tab gets no wider at 1280 px.
 */
export const PowerEditRibbonGroups: React.FC<{ Btn: RibbonButton; extra?: Readonly<Record<string, React.ReactNode>> }> = ({ Btn, extra }) => {
  const { lang } = useUiI18n();
  return (
    <>
      {POWER_EDIT_RIBBON_GROUPS.map((group) => (
        <div className="ribbon-group" key={group.id} data-ribbon-group={group.id}>
          <div className="ribbon-group-body">
            {group.columns.map((col, i) => (
              <div className="ribbon-col" key={i}>
                {col.map((tool) => (
                  <Btn
                    key={tool.cmd}
                    cmd={tool.cmd}
                    label={getLocalizedPowerEditLabel(tool, lang)}
                    icon={tool.icon}
                    describe={tool.when}
                  />
                ))}
                {i === group.columns.length - 1 && extra?.[group.id]}
              </div>
            ))}
          </div>
          <div className="ribbon-group-title">{getLocalizedPowerEditGroupTitle(group, lang)}</div>
        </div>
      ))}
    </>
  );
};
