import type { AppUpdateState } from './appUpdater';

// Only fixed fields and validated scalar values can reach the clipboard or feedback editor.
// Never copy a raw IPC error, URL, filename, machine name or account information.
export function updateSupportText(s: AppUpdateState): string {
  const version = (v: string | null) => v && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(v) ? v : '—';
  const channel = ['msix', 'nsis', 'msi', 'portable', 'web', 'deb', 'appimage', 'dmg'].includes(s.bundleKind)
    ? s.bundleKind : 'unknown';
  const code = s.updateSource === 'store' && /^(?:0x[A-F0-9]{8}|STORE_[A-Z_]{1,20}|UPDATER_BUSY|INSTANCE_PROBE_FAILED|OTHER_(?:INSTANCES|SESSIONS)_RUNNING)$/.test(s.error ?? '')
    ? s.error : s.errorCode;
  return [
    'Desk2D ' + version(s.currentVersion) + ' · ' + (channel === 'msix' ? 'Microsoft Store (MSIX)' : channel),
    s.windowsBuild && Number.isInteger(s.windowsBuild) ? 'Windows build ' + s.windowsBuild : '',
    'Update · ' + (s.availableVersion ? version(s.availableVersion) : s.updateSource === 'store' ? 'Store' : '—'),
    'Status · ' + s.status + (s.errorPhase ? ' / ' + s.errorPhase : ''),
    code ? 'Code · ' + code : '',
    s.autoUpdateDeferredReason ? 'Deferred · ' + s.autoUpdateDeferredReason : '',
    s.storeReceipt ? 'Launch check · ' + s.storeReceipt : '',
    s.installOnExitArmed ? 'Install on close' : '',
  ].filter(Boolean).join('\n');
}

export function storeGuidance(code: string | null, da: boolean): string {
  switch (code) {
    case '0x80004004':
    case '0x800704C7':
    case 'STORE_CANCELED':
      return da ? 'Opdateringen blev afbrudt. Prøv igen, når du er klar.' : 'The update stopped. Try again when ready.';
    case 'STORE_WIFI':
      return da ? 'Opret forbindelse til wi-fi og prøv igen.' : 'Connect to Wi-Fi and try again.';
    case 'STORE_BATTERY':
      return da ? 'Tilslut strøm og prøv igen.' : 'Connect to power and try again.';
    case '0x80070070':
      return da ? 'Frigør plads på drevet og prøv igen.' : 'Free up disk space and try again.';
    case '0x80070005':
      return da ? 'Adgang nægtet. Prøv i Microsoft Store. Spørg IT, hvis adgangen stadig er blokeret.' : 'Access denied. Try Microsoft Store. Ask IT if access is still blocked.';
    case 'OTHER_INSTANCES_RUNNING':
    case 'OTHER_SESSIONS_RUNNING':
    case '0x80073D02':
      return da ? 'Gem arbejdet og luk andre Desk2D-vinduer, også i andre sessioner.' : 'Save your work and close other Desk2D windows, including other sessions.';
    case '0x80072EE7':
    case '0x80072EFD':
      return da ? 'Kontrollér internetforbindelsen og prøv igen.' : 'Check your internet connection and try again.';
    default:
      return da ? 'Prøv igen eller åbn Microsoft Store og vælg Opdater ved Desk2D.' : 'Try again or open Microsoft Store and select Update next to Desk2D.';
  }
}
