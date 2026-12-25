import { describe, expect, it } from 'vitest';
import ribbon from './Ribbon.tsx?raw';
import app from '../App.tsx?raw';

// The QuickCalc buttons show their open state like the Layers and Quick Measure toggles,
// so the ribbon tells an open panel apart from a button that is only under the mouse.
describe('QuickCalc ribbon buttons', () => {
  it('are active while the QuickCalc panel is open', () => {
    const buttons = [...ribbon.matchAll(/<ToolBtn cmd="CAL"[^\n]*\/>/g)].map((m) => m[0]);
    expect(buttons.length).toBe(2);
    for (const b of buttons) expect(b).toContain('open={props.quickCalcOpen}');
    expect(ribbon).toContain('const active = open || activeCommand === cmd;');
    expect(app).toContain("quickCalcOpen={toolPanel?.id === 'calc'}");
  });

  // Side finding from the Academy close fix: a second click on Calc / QuickCalc must close the panel, like its ✕.
  it('toggle QuickCalc instead of only opening it', () => {
    const buttons = [...ribbon.matchAll(/<ToolBtn cmd="CAL"[^\n]*\/>/g)].map((m) => m[0]);
    for (const b of buttons) {
      expect(b).toContain('onClick={props.onToggleQuickCalc}');
      expect(b).not.toContain("onOpenDialog('calc')");
    }
    expect(app).toContain('onToggleQuickCalc={toggleQuickCalc}');
    expect(app).toMatch(/if \(quickCalcOpen\) closeToolPanel\(\);\s*else openModal\('calc'\);/);
  });
});
