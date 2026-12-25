import type { DrawingSettings } from './types';

/**
 * Produce concise canonical English command-history log lines when drafting aids
 * are toggled from the Status Bar or function keys. `runnerResultText.ts` translates
 * each canonical line into the user's active UI language.
 */
export function draftingToggleLogLines(
  prev: DrawingSettings,
  patch: Partial<DrawingSettings>,
): string[] {
  const lines: string[] = [];

  if (patch.gridVisible !== undefined && patch.gridVisible !== prev.gridVisible) {
    lines.push(`GRID: ${patch.gridVisible ? 'ON' : 'OFF'}.`);
  }
  if (patch.snapEnabled !== undefined && patch.snapEnabled !== prev.snapEnabled) {
    lines.push(`SNAP: ${patch.snapEnabled ? 'ON' : 'OFF'}.`);
  }

  const orthoChanged = patch.ortho !== undefined && patch.ortho !== prev.ortho;
  const polarChanged = patch.polar !== undefined && patch.polar !== prev.polar;
  const polarDegChanged = patch.polarAngleDeg !== undefined && patch.polarAngleDeg !== prev.polarAngleDeg;

  if (patch.polarAngleDeg !== undefined && (polarDegChanged || polarChanged)) {
    const deg = patch.polarAngleDeg;
    const turnedPolarOn = patch.polar === true && !prev.polar;
    const turnedOrthoOff = patch.ortho === false && prev.ortho;
    if (turnedPolarOn && turnedOrthoOff) {
      lines.push(`POLAR: ON (${deg}°, ORTHO OFF).`);
    } else if (turnedPolarOn) {
      lines.push(`POLAR: ON (${deg}°).`);
    } else if (polarDegChanged) {
      lines.push(`POLAR: ${deg}°.`);
    }
  } else if (orthoChanged && patch.ortho === true) {
    const turnedPolarOff = patch.polar === false && prev.polar;
    lines.push(turnedPolarOff ? 'ORTHO: ON (POLAR OFF).' : 'ORTHO: ON.');
  } else if (polarChanged && patch.polar === true) {
    const turnedOrthoOff = patch.ortho === false && prev.ortho;
    lines.push(turnedOrthoOff ? 'POLAR: ON (ORTHO OFF).' : 'POLAR: ON.');
  } else {
    if (orthoChanged) lines.push(`ORTHO: ${patch.ortho ? 'ON' : 'OFF'}.`);
    if (polarChanged) lines.push(`POLAR: ${patch.polar ? 'ON' : 'OFF'}.`);
  }

  if (patch.osnapEnabled !== undefined && patch.osnapEnabled !== prev.osnapEnabled) {
    lines.push(`OSNAP: ${patch.osnapEnabled ? 'ON' : 'OFF'}.`);
  }
  if (patch.otrack !== undefined && patch.otrack !== prev.otrack) {
    lines.push(`OTRACK: ${patch.otrack ? 'ON' : 'OFF'}.`);
  }
  if (patch.dynInput !== undefined && patch.dynInput !== prev.dynInput) {
    lines.push(`DYNMODE: ${patch.dynInput ? 'ON' : 'OFF'}.`);
  }
  if (patch.showLineweights !== undefined && patch.showLineweights !== prev.showLineweights) {
    lines.push(`LWT: ${patch.showLineweights ? 'ON' : 'OFF'}.`);
  }
  if (patch.annotativeScale !== undefined && patch.annotativeScale !== (prev.annotativeScale ?? 1)) {
    lines.push(`CANNOSCALE: 1:${patch.annotativeScale}.`);
  }

  return lines;
}
