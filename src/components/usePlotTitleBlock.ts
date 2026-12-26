import { useLayoutEffect } from 'react';
import type { PlotMemoryHandle } from '@core/plotChoices';
import { usePanelState } from './panelUndo';

/** Plot and Publish share a default. Undo must also restore an unset choice (automatic detection). */
export function usePlotTitleBlock(memory?: PlotMemoryHandle) {
  const [choice, setChoice] = usePanelState(() => memory?.modelTitleBlock());
  useLayoutEffect(() => {
    if (memory && memory.modelTitleBlock() !== choice) memory.setModelTitleBlock(choice);
  }, [memory, choice]);
  return [choice, setChoice] as const;
}
