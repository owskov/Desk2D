import React from 'react';
import { POWER_EDIT_RIBBON_GROUPS, formatPowerEditTooltip } from '@core/index';

type RibbonButton = React.ComponentType<{ cmd: string; label: string; icon?: string; title?: string }>;

/**
 * Tools tab › Power Edit groups (preview group `power_edit_tools`). Rendered from `POWER_EDIT_RIBBON_GROUPS`
 * so every one of the 30 commands has exactly one discoverable button with a full-word label and a
 * plain-language tooltip; columns hold at most 3 compact buttons so group titles stay inside the Ribbon.
 */
export const PowerEditRibbonGroups: React.FC<{ Btn: RibbonButton }> = ({ Btn }) => (
  <>
    {POWER_EDIT_RIBBON_GROUPS.map((group) => (
      <div className="ribbon-group" key={group.id} data-ribbon-group={group.id}>
        <div className="ribbon-group-body">
          {group.columns.map((col, i) => (
            <div className="ribbon-col" key={i}>
              {col.map((tool) => (
                <Btn key={tool.cmd} cmd={tool.cmd} label={tool.label} icon={tool.icon} title={formatPowerEditTooltip(tool)} />
              ))}
            </div>
          ))}
        </div>
        <div className="ribbon-group-title">{group.title}</div>
      </div>
    ))}
  </>
);
