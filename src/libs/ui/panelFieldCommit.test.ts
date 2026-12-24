import { describe, expect, it } from 'vitest';
import { finishSidePanelEdit, isInSidePanel, type FocusedElementLike } from './panelFieldCommit';

/** A focused element inside (or outside) a side panel; counts its blur calls. */
const focused = (inPanel: boolean) => {
  const el = {
    blurs: 0,
    closest: (selector: string) => (inPanel && selector === '.cad-dock-panel' ? {} : null),
    blur() {
      el.blurs += 1;
    },
  };
  return el;
};

describe('finishSidePanelEdit (egenskaber-klik-flytter-01)', () => {
  it('leaves a focused Properties or Layers element before the drawing handles the press', () => {
    const field = focused(true);
    expect(isInSidePanel(field)).toBe(true);
    expect(finishSidePanelEdit(field)).toBe(true);
    expect(field.blurs).toBe(1);
  });

  it('keeps the focus elsewhere: the command line, the Ribbon, a dialog or nothing', () => {
    const cli = focused(false);
    expect(finishSidePanelEdit(cli)).toBe(false);
    expect(cli.blurs).toBe(0);
    expect(finishSidePanelEdit(null)).toBe(false);
    expect(finishSidePanelEdit(undefined)).toBe(false);
    expect(finishSidePanelEdit({} as FocusedElementLike)).toBe(false);
  });
});
