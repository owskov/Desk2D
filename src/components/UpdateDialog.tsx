import React, { useEffect, useRef, useState } from 'react';
import {
  AppLanguage,
  AppUpdateMode,
  AppUpdateState,
  ApplyAppUpdateOptions,
  DESK2D_CHANGELOG_URL_DA,
  DESK2D_CHANGELOG_URL_EN,
  DESK2D_MS_STORE_APP_URL,
  DESK2D_MS_STORE_WEB_URL,
  getManualDownloadSectionUrl,
  hasActionableAppUpdate,
  openAllowedUpdateUrl,
  refreshAppUpdateSafetyStatus,
  tUi,
} from '@core/index';

export interface UpdateDialogProps {
  updateState: AppUpdateState;
  uiLang: AppLanguage;
  hasUnsavedWork: boolean;
  hasActiveBedit?: boolean;
  onClose: () => void;
  onCheckNow: () => void;
  onApplyUpdate: (options?: ApplyAppUpdateOptions) => void;
  onSkipVersion: () => void;
  onChangeMode: (mode: AppUpdateMode) => void;
  updateTelemetryConsent?: boolean;
  onChangeTelemetryConsent?: (enabled: boolean) => void;
  onSaveAllDrawings?: () => boolean | Promise<boolean>;
}

type UpdateChoice = 'auto' | 'oneclick' | 'manual';

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function resolveSavedChoice(
  mode: AppUpdateMode,
  telemetryConsent: boolean,
): UpdateChoice {
  if (telemetryConsent && mode === 'auto') return 'auto';
  if (telemetryConsent) return 'oneclick';
  return 'manual';
}

function resolveInitialChoice(
  updateState: AppUpdateState,
  telemetryConsent: boolean,
): UpdateChoice {
  if (updateState.bundleKind === 'msix' || updateState.updateSource === 'manifest-download') {
    return 'manual';
  }
  if (telemetryConsent && updateState.mode === 'auto') return 'auto';
  if (telemetryConsent) return 'oneclick';
  if (updateState.mode === 'off') return 'manual';
  // First-time user seeing an available update (or opening dialog): highlight Automatic (*) by default
  // so 1-click and automatic updates are immediately clear and inviting without auto-enabling anything.
  return hasActionableAppUpdate(updateState) ? 'auto' : 'manual';
}

const IconRefresh: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <polyline points="21 3 21 9 15 9" />
  </svg>
);

const IconBolt: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </svg>
);

const IconDownload: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

const IconShield: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
  </svg>
);

const IconSparkles: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
    <path d="M19 3v4" />
    <path d="M21 5h-4" />
  </svg>
);

export const UpdateDialog: React.FC<UpdateDialogProps> = ({
  updateState,
  uiLang,
  hasUnsavedWork,
  hasActiveBedit = false,
  onClose,
  onCheckNow,
  onApplyUpdate,
  onSkipVersion,
  onChangeMode,
  updateTelemetryConsent = false,
  onChangeTelemetryConsent,
  onSaveAllDrawings,
}) => {
  const isDa = uiLang === 'da';
  const notes = updateState.releaseNotes;
  const actionable = hasActionableAppUpdate(updateState);
  const installing = updateState.status === 'installing';
  const downloading = updateState.status === 'downloading';
  const busy = updateState.status === 'checking' || downloading || installing;

  const [selectedChoice, setSelectedChoice] = useState<UpdateChoice>(() =>
    resolveInitialChoice(updateState, updateTelemetryConsent),
  );
  const [justSavedChoice, setJustSavedChoice] = useState<UpdateChoice | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [backupTriggered, setBackupTriggered] = useState(false);
  const userTouchedChoiceRef = useRef(false);
  const prevActionableRef = useRef(actionable);
  const radioRefs = useRef<Record<UpdateChoice, HTMLButtonElement | null>>({
    auto: null,
    oneclick: null,
    manual: null,
  });

  const savedChoice = resolveSavedChoice(updateState.mode, updateTelemetryConsent);

  const selectChoice = (choice: UpdateChoice) => {
    userTouchedChoiceRef.current = true;
    setSelectedChoice(choice);
    if (justSavedChoice && justSavedChoice !== choice) {
      setJustSavedChoice(null);
    }
  };

  useEffect(() => {
    if (!justSavedChoice) return;
    const t = window.setTimeout(() => setJustSavedChoice(null), 3500);
    return () => window.clearTimeout(t);
  }, [justSavedChoice]);

  // Sync default tile when an update switches to manifest-download (e.g. MSI / Portable / MSIX Store)
  // OR when opening during checking/idle and an actionable update arrives before the user clicks a card.
  useEffect(() => {
    const becameActionable = actionable && !prevActionableRef.current;
    prevActionableRef.current = actionable;
    if (updateState.bundleKind === 'msix' || updateState.updateSource === 'manifest-download') {
      setSelectedChoice('manual');
      return;
    }
    if (becameActionable && !userTouchedChoiceRef.current) {
      setSelectedChoice(resolveInitialChoice(updateState, updateTelemetryConsent));
    }
  }, [actionable, updateState, updateTelemetryConsent]);

  // Reset explicit confirmations whenever unsaved state or target version changes.
  useEffect(() => {
    if (!hasUnsavedWork) {
      setConfirmDiscard(false);
      setBackupTriggered(false);
    }
  }, [hasUnsavedWork]);

  useEffect(() => {
    setConfirmDiscard(false);
    setBackupTriggered(false);
  }, [updateState.availableVersion]);

  // Refresh running Desk2D windows/RDS sessions on mount and window focus so closing another
  // Desk2D window immediately clears a staged multi-instance lock without requiring a network re-check.
  useEffect(() => {
    if (updateState.runtime !== 'tauri') return;
    void refreshAppUpdateSafetyStatus();
    const onFocus = () => {
      void refreshAppUpdateSafetyStatus();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [updateState.runtime]);

  const isMsixStore = updateState.bundleKind === 'msix';
  const isWebUpdate = updateState.runtime === 'web' || updateState.updateSource === 'sw';
  const isManifestOnly = isMsixStore || updateState.updateSource === 'manifest-download';
  const inAppChoiceSelected = selectedChoice === 'auto' || selectedChoice === 'oneclick';
  const requiresRestartOrReload =
    inAppChoiceSelected && (isWebUpdate || updateState.updateSource === 'tauri-native');

  const needsDiscardConfirmation = actionable && requiresRestartOrReload && hasUnsavedWork;
  const blockedByMultiInstance =
    actionable &&
    inAppChoiceSelected &&
    updateState.updateSource === 'tauri-native' &&
    (updateState.otherInstancesRunning ||
      updateState.otherSessionInstanceCount > 0 ||
      updateState.instanceProbeFailed);

  const primaryBlocked =
    busy ||
    (needsDiscardConfirmation && !confirmDiscard) ||
    blockedByMultiInstance;

  const changelogUrl = isDa
    ? notes?.changelogUrlDa || DESK2D_CHANGELOG_URL_DA
    : notes?.changelogUrl || DESK2D_CHANGELOG_URL_EN;
  const downloadSectionUrl = getManualDownloadSectionUrl(uiLang);
  const downloadSectionDisplay = isDa ? 'desk2d.com/da/#download' : 'desk2d.com/#download';

  const errorHeading =
    updateState.errorPhase === 'install'
      ? tUi('update.dialog.errorInstallTitle', uiLang)
      : updateState.errorPhase === 'download'
        ? tUi('update.dialog.errorDownloadTitle', uiLang)
        : tUi('update.dialog.errorCheckTitle', uiLang);

  const localizedErrorMessage = (() => {
    if (updateState.errorCode === 'offline') return tUi('update.dialog.errorOffline', uiLang);
    if (updateState.errorCode === 'busy') return tUi('update.dialog.errorBusy', uiLang);
    if (updateState.errorCode === 'sw-not-ready') return tUi('update.dialog.errorSwNotReady', uiLang);
    if (updateState.errorCode === 'other-instances') return tUi('update.dialog.errorMultiInstance', uiLang);
    if (updateState.errorCode === 'other-sessions') return tUi('update.dialog.errorOtherSessions', uiLang);
    if (updateState.errorCode === 'instance-probe-failed') return tUi('update.dialog.errorInstanceProbe', uiLang);
    return updateState.error;
  })();

  const showErrorCard =
    Boolean(localizedErrorMessage) &&
    updateState.errorCode !== 'unsaved-work' &&
    updateState.errorCode !== 'other-instances' &&
    updateState.errorCode !== 'other-sessions' &&
    updateState.errorCode !== 'instance-probe-failed' &&
    updateState.errorCode !== 'telemetry-consent-required';

  const handleOpenExternal = (e: React.MouseEvent<HTMLAnchorElement>, url: string) => {
    e.preventDefault();
    void openAllowedUpdateUrl(url);
  };

  const handleSavePreferenceOnly = (choice: UpdateChoice) => {
    if (choice === 'auto') {
      onChangeTelemetryConsent?.(true);
      onChangeMode('auto');
      setJustSavedChoice('auto');
      return;
    }
    if (choice === 'oneclick') {
      onChangeTelemetryConsent?.(true);
      onChangeMode('notify');
      setJustSavedChoice('oneclick');
      return;
    }
    // Manual (***): turn off update statistics; keep quiet notifications so user still sees when a release exists.
    onChangeTelemetryConsent?.(false);
    if (updateState.mode === 'auto') {
      onChangeMode('notify');
    }
    setJustSavedChoice('manual');
  };

  const handleRadioKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    focusedChoice: UpdateChoice,
  ) => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0;
    if (!step) return;
    const enabledChoices: UpdateChoice[] =
      isManifestOnly || installing || downloading
        ? installing || downloading
          ? []
          : ['manual']
        : ['auto', 'oneclick', 'manual'];
    if (enabledChoices.length <= 1) return;
    e.preventDefault();
    const curIdx = enabledChoices.indexOf(focusedChoice);
    const baseIdx = curIdx >= 0 ? curIdx : Math.max(0, enabledChoices.indexOf(selectedChoice));
    const nextChoice = enabledChoices[(baseIdx + step + enabledChoices.length) % enabledChoices.length];
    selectChoice(nextChoice);
    radioRefs.current[nextChoice]?.focus();
  };

  const handlePrimaryUpdateClick = () => {
    if (!actionable || selectedChoice === 'manual' || isManifestOnly) return;
    const nextMode: AppUpdateMode = selectedChoice === 'auto' ? 'auto' : 'notify';
    onApplyUpdate({
      allowDiscardUnsaved: confirmDiscard,
      enableTelemetryConsent: true,
      nextMode,
    });
  };

  const primaryBtnLabel = (() => {
    if (downloading) {
      return updateState.downloadProgress !== null
        ? `${tUi('update.btn.downloading', uiLang)} (${updateState.downloadProgress}%)`
        : tUi('update.btn.downloading', uiLang);
    }
    if (installing) {
      return tUi('update.btn.installing', uiLang);
    }
    if (updateState.status === 'ready-to-restart' && !isWebUpdate) {
      return tUi('update.dialog.actionRestart', uiLang);
    }
    if (selectedChoice === 'auto') {
      return isWebUpdate
        ? tUi('update.dialog.actionAutoEnableAndReload', uiLang)
        : tUi('update.dialog.actionAutoEnableAndUpdate', uiLang);
    }
    if (isWebUpdate) {
      return tUi('update.dialog.actionReload', uiLang);
    }
    return updateState.availableVersion
      ? `${tUi('update.dialog.actionInstall', uiLang)} (v${updateState.availableVersion})`
      : tUi('update.dialog.actionInstall', uiLang);
  })();

  const actionBarSummary = (() => {
    if (actionable && !isManifestOnly) {
      if (selectedChoice === 'auto') {
        return {
          title: updateState.availableVersion
            ? `${tUi('update.dialog.actionAutoSummary', uiLang)} (v${updateState.availableVersion})`
            : tUi('update.dialog.actionAutoSummary', uiLang),
          sub: tUi('update.dialog.actionAutoSummarySub', uiLang),
        };
      }
      if (selectedChoice === 'oneclick') {
        return {
          title: tUi('update.dialog.actionOneClickSummary', uiLang),
          sub: isWebUpdate
            ? tUi('update.dialog.actionOneClickWebSummarySub', uiLang)
            : tUi('update.dialog.actionOneClickSummarySub', uiLang),
        };
      }
    }
    if (selectedChoice === 'manual' || isManifestOnly) {
      return {
        title: tUi('update.dialog.actionManualSummary', uiLang),
        sub: isManifestOnly
          ? tUi('update.dialog.actionUnsupportedInAppSub', uiLang)
          : savedChoice !== 'manual'
            ? tUi('update.dialog.actionManualUnsavedSub', uiLang)
            : actionable
              ? tUi('update.dialog.actionManualSummarySub', uiLang)
              : tUi('update.dialog.prefSavedManual', uiLang),
      };
    }
    if (selectedChoice === 'auto') {
      return {
        title: `${tUi('update.dialog.modeAutoTitle', uiLang)} (*)`,
        sub: tUi('update.dialog.prefSavedAuto', uiLang),
      };
    }
    return {
      title: `${tUi('update.dialog.modeOneClickTitle', uiLang)} (**)`,
      sub: tUi('update.dialog.prefSavedOneClick', uiLang),
    };
  })();

  const cuePrefix = tUi('update.dialog.modeCuePrefix', uiLang);

  return (
    <>
      <div className="modal-header update-modal-header">
        <div className="update-header-left">
          <h3 id="desk2d-modal-title">{tUi('update.dialog.title', uiLang)}</h3>
          <span className="update-ver-pill">
            <span>v{updateState.currentVersion}</span>
            {actionable && updateState.availableVersion && (
              <>
                <span aria-hidden="true">→</span>
                <strong data-testid="update-available-version">v{updateState.availableVersion}</strong>
              </>
            )}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={installing}
          aria-label={tUi('dialog.close', uiLang)}
          title={`${tUi('dialog.close', uiLang)} (Esc)`}
        >
          ✕
        </button>
      </div>

      <div className="modal-body update-dialog-body" data-testid="update-dialog">
        {/* Compact Status / Progress Banners */}
        {updateState.status === 'checking' && (
          <div className="update-status-card" role="status" aria-live="polite">
            {tUi('update.dialog.checking', uiLang)}
          </div>
        )}

        {updateState.status === 'up-to-date' && (
          <div className="update-status-card update-status-card--ok" role="status" aria-live="polite">
            <strong>✓ {tUi('update.dialog.upToDate', uiLang)}</strong>
          </div>
        )}

        {updateState.status === 'idle' && (
          <div className="update-status-card" role="status" aria-live="polite">
            {tUi('update.dialog.idle', uiLang)}
          </div>
        )}

        {showErrorCard && (
          <div className="update-status-card update-status-card--warn" role="alert" data-testid="update-error-card">
            <strong>{errorHeading}</strong>
            <p className="update-status-sub">{localizedErrorMessage}</p>
          </div>
        )}

        {downloading && (
          <div className="update-status-card update-status-card--accent" role="status" aria-live="polite">
            <div className="update-progress-head">
              <span>{tUi('update.dialog.downloading', uiLang)}</span>
              <strong>
                {updateState.downloadProgress !== null ? `${updateState.downloadProgress}%` : ''}
                {updateState.downloadedBytes > 0
                  ? ` (${formatByteSize(updateState.downloadedBytes)}${updateState.totalBytes ? ` / ${formatByteSize(updateState.totalBytes)}` : ''})`
                  : ''}
              </strong>
            </div>
            <div
              className="update-progress-track"
              role="progressbar"
              aria-label={tUi('update.dialog.downloading', uiLang)}
              aria-valuemin={0}
              aria-valuemax={100}
              {...(updateState.downloadProgress !== null ? { 'aria-valuenow': updateState.downloadProgress } : {})}
            >
              <div
                className="update-progress-fill"
                style={{ width: `${Math.max(6, Math.min(100, updateState.downloadProgress ?? 18))}%` }}
              />
            </div>
          </div>
        )}

        {installing && (
          <div className="update-status-card update-status-card--accent" role="status" aria-live="polite">
            {tUi('update.dialog.installing', uiLang)}
          </div>
        )}

        {updateState.status === 'ready-to-restart' && (
          <div className="update-status-card update-status-card--accent" role="status" aria-live="polite">
            <strong>{tUi('update.dialog.readyTitle', uiLang)}</strong>
            {updateState.autoUpdateDeferredReason === 'drawing-open' && (
              <p className="update-status-sub">{tUi('update.dialog.deferredDrawing', uiLang)}</p>
            )}
            {(updateState.autoUpdateDeferredReason === 'other-instances' ||
              updateState.autoUpdateDeferredReason === 'other-sessions' ||
              updateState.autoUpdateDeferredReason === 'instance-probe-failed') && (
              <p className="update-status-sub">{tUi('update.dialog.deferredMultiInstance', uiLang)}</p>
            )}
            {updateState.autoUpdateDeferredReason === 'mode-changed' && (
              <p className="update-status-sub">{tUi('update.dialog.deferredModeChanged', uiLang)}</p>
            )}
          </div>
        )}

        {isMsixStore ? (
          <div
            className={`update-store-card${actionable ? ' is-available' : ''}`}
            data-testid="update-store-managed-bar"
          >
            {actionable ? (
              <>
                <strong className="update-store-title">
                  {tUi('update.dialog.storeAvailableTitle', uiLang)}
                  {updateState.availableVersion ? ` · v${updateState.availableVersion}` : ''}
                </strong>
                <p className="update-store-body">{tUi('update.dialog.storeAvailableBody', uiLang)}</p>
                <ol className="update-store-steps" data-testid="update-store-steps">
                  <li>{tUi('update.dialog.storeStep1', uiLang)}</li>
                  <li>{tUi('update.dialog.storeStep2', uiLang)}</li>
                  <li>{tUi('update.dialog.storeStep3', uiLang)}</li>
                </ol>
                <p className="update-store-note">{tUi('update.dialog.storeNotYet', uiLang)}</p>
              </>
            ) : (
              <>
                <strong className="update-store-title">{tUi('update.dialog.storeManagedTitle', uiLang)}</strong>
                <p className="update-store-body">
                  {tUi(
                    updateState.status === 'up-to-date' ? 'update.dialog.storeUpToDateBody' : 'update.dialog.storeManagedSub',
                    uiLang,
                  )}
                </p>
              </>
            )}
          </div>
        ) : (
          <>
            {/* 3 Visual Mode Selector Cards (Proposal C with * / ** / ***) */}
            <div
              className="update-mode-grid"
              role="radiogroup"
              aria-label={tUi('settings.updates.modeLabel', uiLang)}
              data-testid="update-mode-grid"
            >
          <button
            ref={(el) => { radioRefs.current.auto = el; }}
            type="button"
            role="radio"
            aria-checked={selectedChoice === 'auto'}
            tabIndex={selectedChoice === 'auto' ? 0 : -1}
            data-testid="update-mode-auto"
            className={`update-mode-tile ${selectedChoice === 'auto' ? 'is-selected' : ''}`}
            disabled={installing || downloading || isManifestOnly}
            onClick={() => selectChoice('auto')}
            onKeyDown={(e) => handleRadioKeyDown(e, 'auto')}
          >
            <div className="update-mode-top">
              <span className="update-mode-icon"><IconRefresh /></span>
              <span className="update-radio-dot" aria-hidden="true" />
            </div>
            <div className="update-mode-name-row">
              <span className="update-mode-name">{tUi('update.dialog.modeAutoTitle', uiLang)}</span>
              <span className="update-star-badge" aria-hidden="true">*</span>
            </div>
            <span className="update-mode-desc">{tUi('update.dialog.modeAutoDesc', uiLang)}</span>
            <span className="update-mode-cue">{cuePrefix} *</span>
          </button>

          <button
            ref={(el) => { radioRefs.current.oneclick = el; }}
            type="button"
            role="radio"
            aria-checked={selectedChoice === 'oneclick'}
            tabIndex={selectedChoice === 'oneclick' ? 0 : -1}
            data-testid="update-mode-oneclick"
            className={`update-mode-tile ${selectedChoice === 'oneclick' ? 'is-selected' : ''}`}
            disabled={installing || downloading || isManifestOnly}
            onClick={() => selectChoice('oneclick')}
            onKeyDown={(e) => handleRadioKeyDown(e, 'oneclick')}
          >
            <div className="update-mode-top">
              <span className="update-mode-icon"><IconBolt /></span>
              <span className="update-radio-dot" aria-hidden="true" />
            </div>
            <div className="update-mode-name-row">
              <span className="update-mode-name">{tUi('update.dialog.modeOneClickTitle', uiLang)}</span>
              <span className="update-star-badge" aria-hidden="true">**</span>
            </div>
            <span className="update-mode-desc">{tUi('update.dialog.modeOneClickDesc', uiLang)}</span>
            <span className="update-mode-cue">{cuePrefix} **</span>
          </button>

          <button
            ref={(el) => { radioRefs.current.manual = el; }}
            type="button"
            role="radio"
            aria-checked={selectedChoice === 'manual'}
            tabIndex={selectedChoice === 'manual' ? 0 : -1}
            data-testid="update-mode-manual"
            className={`update-mode-tile ${selectedChoice === 'manual' ? 'is-selected' : ''}`}
            disabled={installing || downloading}
            onClick={() => selectChoice('manual')}
            onKeyDown={(e) => handleRadioKeyDown(e, 'manual')}
          >
            <div className="update-mode-top">
              <span className="update-mode-icon"><IconDownload /></span>
              <span className="update-radio-dot" aria-hidden="true" />
            </div>
            <div className="update-mode-name-row">
              <span className="update-mode-name">{tUi('update.dialog.modeManualTitle', uiLang)}</span>
              <span className="update-star-badge" aria-hidden="true">***</span>
            </div>
            <span className="update-mode-desc">{tUi('update.dialog.modeManualDesc', uiLang)}</span>
            <span className="update-mode-cue">{cuePrefix} ***</span>
          </button>
        </div>

        {/* Shared CAD Save Gate (shown only when in-app restart/reload would discard unsaved edits) */}
        {needsDiscardConfirmation && (
          <div className="update-unsaved-box" role="alert" data-testid="update-unsaved-warning">
            <div className="update-unsaved-head">
              <p>{tUi('update.dialog.unsavedWarn', uiLang)}</p>
              {onSaveAllDrawings && (
                <button
                  type="button"
                  className="mini-btn accent"
                  data-testid="update-save-all-btn"
                  onClick={() => {
                    void Promise.resolve(onSaveAllDrawings()).then((ok) => {
                      if (ok) {
                        setBackupTriggered(true);
                      }
                    });
                  }}
                >
                  {tUi('update.dialog.saveAllBtn', uiLang)}
                </button>
              )}
            </div>
            {hasActiveBedit && (
              <p className="update-status-sub" data-testid="update-bedit-note">
                {tUi('update.dialog.beditNote', uiLang)}
              </p>
            )}
            {backupTriggered && (
              <p className="update-status-sub" data-testid="update-backup-hint">
                {tUi('update.dialog.backupHint', uiLang)}
              </p>
            )}
            <label className="check-inline">
              <input
                type="checkbox"
                data-testid="update-confirm-discard"
                checked={confirmDiscard}
                onChange={(e) => setConfirmDiscard(e.target.checked)}
              />
              <span>{tUi('update.dialog.confirmDiscard', uiLang)}</span>
            </label>
          </div>
        )}

        {/* Multi-Instance Windows / RDS Safety Guard */}
        {blockedByMultiInstance && (
          <div className="update-unsaved-box" role="alert" data-testid="update-multi-instance-warning">
            <div className="update-unsaved-head">
              <p>
                {updateState.instanceProbeFailed
                  ? tUi('update.dialog.instanceProbeWarn', uiLang)
                  : updateState.otherSessionInstanceCount > 0
                    ? tUi('update.dialog.otherSessionsWarn', uiLang)
                    : `${tUi('update.dialog.multiInstanceWarn', uiLang)} (${updateState.sameSessionInstanceCount})`}
              </p>
              <button
                type="button"
                className="mini-btn"
                data-testid="update-recheck-windows-btn"
                onClick={() => {
                  void refreshAppUpdateSafetyStatus();
                }}
              >
                {tUi('update.dialog.recheckWindowsBtn', uiLang)}
              </button>
            </div>
            {(updateState.instanceProbeFailed || updateState.otherSessionInstanceCount > 0) && (
              <a
                href={downloadSectionUrl}
                className="update-changelog-link"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="update-manual-download-fallback"
                onClick={(e) => handleOpenExternal(e, downloadSectionUrl)}
              >
                {downloadSectionDisplay} ↗
              </a>
            )}
          </div>
        )}

        {/* Dynamic Action Bar — adapts cleanly to Automatic (*), 1-Click (**), or Manual (***) */}
        <div className="update-action-bar" data-testid="update-action-bar">
          <div className="update-action-copy">
            <strong className="update-action-title">{actionBarSummary.title}</strong>
            <span className="update-action-sub">{actionBarSummary.sub}</span>
          </div>

          <div className="update-action-controls">
            {selectedChoice === 'manual' || isManifestOnly ? (
              <>
                {savedChoice !== 'manual' ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    data-testid="update-save-pref-btn"
                    disabled={busy}
                    onClick={() => handleSavePreferenceOnly('manual')}
                  >
                    {tUi('update.dialog.savePrefBtn', uiLang)}
                  </button>
                ) : justSavedChoice === 'manual' ? (
                  <span className="update-active-pill" role="status" aria-live="polite" data-testid="update-active-pref-badge">
                    ✓ {tUi('update.dialog.prefSavedCue', uiLang)}
                  </span>
                ) : null}
                <a
                  href={downloadSectionUrl}
                  className="update-download-section-link"
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="update-manual-download-link"
                  onClick={(e) => handleOpenExternal(e, downloadSectionUrl)}
                >
                  <IconDownload />
                  <span>{downloadSectionDisplay} ↗</span>
                </a>
              </>
            ) : actionable ? (
              <button
                type="button"
                className="btn-primary update-primary-cta"
                data-testid="update-apply-btn"
                disabled={primaryBlocked}
                onClick={handlePrimaryUpdateClick}
              >
                {selectedChoice === 'auto' ? <IconRefresh /> : <IconBolt />}
                <span>{primaryBtnLabel}</span>
              </button>
            ) : selectedChoice === savedChoice ? (
              <span className="update-active-pill" role="status" aria-live="polite" data-testid="update-active-pref-badge">
                ✓ {justSavedChoice === selectedChoice
                  ? tUi('update.dialog.prefSavedCue', uiLang)
                  : tUi('update.dialog.prefActiveBadge', uiLang)}
              </span>
            ) : (
              <button
                type="button"
                className="btn-primary update-primary-cta"
                data-testid="update-save-pref-btn"
                disabled={busy}
                onClick={() => handleSavePreferenceOnly(selectedChoice)}
              >
                {selectedChoice === 'auto' ? <IconRefresh /> : <IconBolt />}
                <span>{tUi('update.dialog.savePrefBtn', uiLang)}</span>
              </button>
            )}
          </div>
        </div>

        {/* Statistik-spor Legend Box (* / ** / ***) */}
        <div className="update-trace-box" data-testid="update-trace-box">
          <div className="update-trace-head">
            <span className="update-trace-head-left">
              <IconShield />
              <span>{tUi('update.dialog.traceHeading', uiLang)}</span>
            </span>
            <span className="update-trace-stars-legend" aria-hidden="true">* &nbsp; ** &nbsp; ***</span>
          </div>
          <div className="update-trace-list">
            <div
              className={`update-trace-row ${selectedChoice === 'auto' ? 'is-active' : ''}`}
              data-testid="update-trace-auto"
            >
              <span className="update-trace-stars">*</span>
              <span>
                <strong>{tUi('update.dialog.modeAutoTitle', uiLang)}:</strong>{' '}
                {tUi('update.dialog.traceAuto', uiLang)}
              </span>
            </div>
            <div
              className={`update-trace-row ${selectedChoice === 'oneclick' ? 'is-active' : ''}`}
              data-testid="update-trace-oneclick"
            >
              <span className="update-trace-stars">**</span>
              <span>
                <strong>{tUi('update.dialog.modeOneClickTitle', uiLang)}:</strong>{' '}
                {tUi('update.dialog.traceOneClick', uiLang)}
              </span>
            </div>
            <div
              className={`update-trace-row ${selectedChoice === 'manual' ? 'is-active' : ''}`}
              data-testid="update-trace-manual"
            >
              <span className="update-trace-stars">***</span>
              <span>
                <strong>{tUi('update.dialog.modeManualTitle', uiLang)}:</strong>{' '}
                {tUi('update.dialog.traceManual', uiLang)}
              </span>
            </div>
          </div>
        </div>
          </>
        )}

        {/* Collapsible Release Notes Drawer (keeps actions above the fold with zero scrolling!) */}
        {notes && (actionable || updateState.status === 'up-to-date') && (
          <details
            className="update-notes-drawer"
            data-testid="update-notes-drawer"
            {...(isMsixStore ? { open: true } : {})}
          >
            <summary className="update-notes-summary-bar">
              <span className="update-notes-summary-left">
                <IconSparkles className="update-accent-ico" />
                <span>
                  {tUi('update.dialog.whatsNew', uiLang)} v{notes.version}
                  {notes.date ? ` · ${notes.date}` : ''}
                </span>
              </span>
              <span className="update-notes-chevron" aria-hidden="true">▾</span>
            </summary>
            <div className="update-notes-drawer-body">
              {(isDa ? notes.headlineDa : notes.headlineEn) && (
                <p className="update-notes-headline">{isDa ? notes.headlineDa : notes.headlineEn}</p>
              )}
              {(isDa ? notes.summaryDa : notes.summaryEn) && (
                <p className="update-notes-summary">{isDa ? notes.summaryDa : notes.summaryEn}</p>
              )}
              {notes.highlights.length > 0 && (
                <ul className="update-notes-list">
                  {notes.highlights.map((h, idx) => (
                    <li key={`${h.tagEn}-${idx}`}>
                      {(isDa ? h.tagDa : h.tagEn) && (
                        <span className="update-highlight-tag">{isDa ? h.tagDa : h.tagEn}</span>
                      )}{' '}
                      {isDa ? h.da : h.en}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        )}
      </div>

      <div className="modal-footer update-dialog-footer">
        <div className="update-footer-left">
          <button
            type="button"
            className="update-ghost-btn"
            data-testid="update-check-again-btn"
            disabled={busy}
            onClick={onCheckNow}
          >
            {tUi('update.dialog.checkAgain', uiLang)}
          </button>
          {updateState.status === 'available' && updateState.availableVersion && (
            <button
              type="button"
              className="update-ghost-btn"
              data-testid="update-skip-version-btn"
              onClick={() => {
                onSkipVersion();
                onClose();
              }}
            >
              {tUi('update.dialog.skipVersion', uiLang)}
            </button>
          )}
        </div>
        <div className="update-footer-right">
          <a
            href={changelogUrl}
            className="update-ghost-link"
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => handleOpenExternal(e, changelogUrl)}
          >
            {tUi('update.dialog.fullChangelog', uiLang)}
          </a>
          <button
            type="button"
            className="update-ghost-btn"
            data-testid="update-close-btn"
            disabled={installing}
            onClick={onClose}
          >
            {tUi('update.dialog.close', uiLang)}
          </button>
          {isMsixStore && (
            <a
              href={DESK2D_MS_STORE_WEB_URL}
              className={actionable ? 'btn-primary update-primary-cta update-store-cta' : 'update-ghost-btn update-store-cta'}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="update-ms-store-link"
              data-autofocus
              onClick={(e) => handleOpenExternal(e, DESK2D_MS_STORE_APP_URL)}
            >
              <IconDownload />
              <span>{tUi('update.dialog.openMicrosoftStore', uiLang)}</span>
            </a>
          )}
        </div>
      </div>
    </>
  );
};
