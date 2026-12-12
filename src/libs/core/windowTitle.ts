import { getTauriInvoke } from './appPreferences';

export interface AppWindowTitleInput {
  /** Active drawing's file name (e.g. `Plan.dwg`); omitted when no drawing is shown. */
  fileName?: string | null;
  /** The active drawing (or block edit) has unsaved changes. */
  dirty?: boolean;
  /** Running Desk2D version (e.g. `1.0.0-beta.15`). */
  version: string;
}

/**
 * Window / browser-tab title: active file first (what the taskbar and Alt+Tab show), an unsaved
 * marker, then the Desk2D version, so screenshots and support questions always show the version.
 * Example: `Plan.dwg * — Desk2D v1.0.0-beta.15`.
 */
export function buildAppWindowTitle(input: AppWindowTitleInput): string {
  const version = String(input.version ?? '').trim().replace(/^[vV]/, '');
  const product = version ? `Desk2D v${version}` : 'Desk2D';
  const fileName = String(input.fileName ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!fileName) return product;
  return `${fileName}${input.dirty ? ' *' : ''} — ${product}`;
}

let lastAppliedTitle: string | null = null;

/** Apply the title to the browser tab and, in the desktop app, to the native window title bar. */
export function applyAppWindowTitle(title: string): void {
  if (typeof document !== 'undefined' && document.title !== title) {
    document.title = title;
  }
  if (title === lastAppliedTitle) return;
  lastAppliedTitle = title;
  const invoke = getTauriInvoke();
  if (!invoke) return;
  void Promise.resolve()
    .then(() => invoke('set_window_title', { title }))
    .catch(() => {
      // Older desktop host without the command: keep its static title.
      lastAppliedTitle = null;
    });
}
