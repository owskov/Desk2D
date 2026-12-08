import React, { useEffect, useState } from 'react';
import {
  AppLanguage,
  AppUpdateMode,
  AppUpdateState,
  ApplyAppUpdateOptions,
  DESK2D_CHANGELOG_URL_DA,
  DESK2D_CHANGELOG_URL_EN,
  DESK2D_RELEASES_URL,
  hasActionableAppUpdate,
  openAllowedUpdateUrl,
  openManualAppUpdateDownload,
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
  onManualDownloadNoStats?: () => void;
  onSkipVersion: () => void;
  onChangeMode: (mode: AppUpdateMode) => void;
  updateTelemetryConsent?: boolean;
  onChangeTelemetryConsent?: (enabled: boolean) => void;
  onSaveAllDrawings?: () => boolean | Promise<boolean>;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const UpdateDialog: React.FC<UpdateDialogProps> = ({
  updateState,
  uiLang,
  hasUnsavedWork,
  hasActiveBedit = false,
  onClose,
  onCheckNow,
  onApplyUpdate,
  onManualDownloadNoStats,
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
  const busy =
    updateState.status === 'checking' ||
    updateState.status === 'downloading' ||
    installing;

  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [backupTriggered, setBackupTriggered] = useState(false);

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

  const requiresRestartOrReload =
    updateState.runtime === 'web' ||
    updateState.updateSource === 'sw' ||
    updateState.updateSource === 'tauri-native';
  const needsTelemetryConsent = actionable && requiresRestartOrReload && !updateTelemetryConsent;
  const needsDiscardConfirmation = actionable && requiresRestartOrReload && hasUnsavedWork;
  const blockedByMultiInstance =
    actionable &&
    updateState.updateSource === 'tauri-native' &&
    (updateState.otherInstancesRunning ||
      updateState.otherSessionInstanceCount > 0 ||
      updateState.instanceProbeFailed);
  const primaryBlocked =
    busy ||
    needsTelemetryConsent ||
    (needsDiscardConfirmation && !confirmDiscard) ||
    blockedByMultiInstance;

  const channelLabel =
    updateState.updateSource === 'tauri-native' ||
    (updateState.runtime === 'tauri' && updateState.nativeUpdaterConfigured && updateState.nativeInstallSupported)
      ? tUi('update.dialog.channelNative', uiLang)
      : updateState.runtime === 'web'
        ? tUi('update.dialog.channelWeb', uiLang)
        : tUi('update.dialog.channelDownload', uiLang);

  const changelogUrl = isDa
    ? notes?.changelogUrlDa || DESK2D_CHANGELOG_URL_DA
    : notes?.changelogUrl || DESK2D_CHANGELOG_URL_EN;

  const primaryLabel = (() => {
    if (updateState.status === 'downloading') {
      return updateState.downloadProgress !== null
        ? `${tUi('update.btn.downloading', uiLang)} (${updateState.downloadProgress}%)`
        : tUi('update.btn.downloading', uiLang);
    }
    if (updateState.status === 'installing') {
      return tUi('update.btn.installing', uiLang);
    }
    if (updateState.runtime === 'web' || updateState.updateSource === 'sw') {
      return tUi('update.dialog.actionReload', uiLang);
    }
    if (updateState.updateSource === 'tauri-native') {
      if (updateState.status === 'ready-to-restart') {
        return tUi('update.dialog.actionRestart', uiLang);
      }
      return tUi('update.dialog.actionInstall', uiLang);
    }
    if (notes) {
      return isDa ? notes.downloadLabelDa : notes.downloadLabelEn;
    }
    return tUi('update.dialog.actionDownloadFallback', uiLang);
  })();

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

  const handleManualNoStats = () => {
    if (onManualDownloadNoStats) {
      onManualDownloadNoStats();
      return;
    }
    void openManualAppUpdateDownload();
  };

  const handleOpenExternal = (e: React.MouseEvent<HTMLAnchorElement>, url: string) => {
    e.preventDefault();
    void openAllowedUpdateUrl(url);
  };

  return (
    <>
      <div className="modal-header">
        <h3 id="desk2d-modal-title">{tUi('update.dialog.title', uiLang)}</h3>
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
        {/* Version comparison header */}
        <div className="update-version-row">
          <div className="update-version-cell">
            <span className="update-version-label">{tUi('update.dialog.currentVersion', uiLang)}</span>
            <strong className="update-version-value">v{updateState.currentVersion}</strong>
          </div>
          {actionable && updateState.availableVersion && (
            <>
              <span className="update-version-arrow" aria-hidden="true">→</span>
              <div className="update-version-cell update-version-cell--new">
                <span className="update-version-label">{tUi('update.dialog.latestVersion', uiLang)}</span>
                <strong className="update-version-value" data-testid="update-available-version">
                  v{updateState.availableVersion}
                </strong>
              </div>
            </>
          )}
          <span className="update-channel-pill">{channelLabel}</span>
        </div>

        {/* Status banner */}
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

        {updateState.status === 'available' && (
          <div className="update-status-card update-status-card--accent" role="status" aria-live="polite">
            <strong>{tUi('update.dialog.availableTitle', uiLang)}</strong>
          </div>
        )}

        {showErrorCard && (
          <div className="update-status-card update-status-card--warn" role="alert" data-testid="update-error-card">
            <strong>{errorHeading}</strong>
            <p className="update-status-sub">{localizedErrorMessage}</p>
          </div>
        )}

        {updateState.status === 'downloading' && (
          <div className="update-status-card" role="status" aria-live="polite">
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

        {updateState.status === 'installing' && (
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

        {/* Shared CAD Save Gate */}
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

        {/* Multi-Instance Windows / RDS Safety Guard (hard-blocked: never kills another window or RDS session!) */}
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
                href={notes?.downloadUrl || DESK2D_RELEASES_URL}
                className="update-changelog-link"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="update-manual-download-fallback"
                onClick={(e) => handleOpenExternal(e, notes?.downloadUrl || DESK2D_RELEASES_URL)}
              >
                {tUi('update.dialog.actionDownloadFallback', uiLang)} ↗
              </a>
            )}
          </div>
        )}

        {/* Release Notes */}
        {notes && (actionable || updateState.status === 'up-to-date') && (
          <div className="update-notes-card">
            <div className="update-notes-head">
              <strong>
                v{notes.version}
                {notes.date ? ` · ${notes.date}` : ''}
              </strong>
              <a
                href={changelogUrl}
                className="update-changelog-link"
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => handleOpenExternal(e, changelogUrl)}
              >
                {tUi('update.dialog.fullChangelog', uiLang)}
              </a>
            </div>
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
        )}

        {/* Auto-update & opt-in update statistics preferences right inside the dialog */}
        <div className="update-pref-box">
          {needsTelemetryConsent && (
            <div className="update-status-card" role="status" data-testid="update-telemetry-consent-gate" style={{ marginBottom: 8 }}>
              <p className="update-status-sub" style={{ margin: 0 }}>
                {updateState.runtime === 'web'
                  ? tUi('update.dialog.consentRequiredHintWeb', uiLang)
                  : tUi('update.dialog.consentRequiredHint', uiLang)}
              </p>
            </div>
          )}
          {onChangeTelemetryConsent && (
            <>
              <label className="check-inline">
                <input
                  type="checkbox"
                  data-testid="update-dialog-telemetry-toggle"
                  checked={updateTelemetryConsent}
                  onChange={(e) => onChangeTelemetryConsent(e.target.checked)}
                />
                <span>{tUi('settings.updates.telemetryToggle', uiLang)}</span>
              </label>
              <p className="prop-hint" style={{ margin: '4px 0 8px' }}>
                {tUi('settings.updates.telemetryDesc', uiLang)}
              </p>
            </>
          )}
          <label className="check-inline" style={{ opacity: updateTelemetryConsent ? 1 : 0.65 }}>
            <input
              type="checkbox"
              data-testid="update-dialog-auto-toggle"
              checked={updateTelemetryConsent && updateState.mode === 'auto'}
              disabled={!updateTelemetryConsent}
              onChange={(e) => onChangeMode(e.target.checked ? 'auto' : 'notify')}
            />
            <span>{tUi('update.dialog.autoToggle', uiLang)}</span>
          </label>
          {!updateTelemetryConsent && (
            <p className="prop-hint" data-testid="update-dialog-auto-consent-hint" style={{ margin: '4px 0 0' }}>
              {tUi('settings.updates.autoConsentHint', uiLang)}
            </p>
          )}
          <p className="prop-hint" style={{ margin: '6px 0 0' }}>
            {tUi('settings.updates.privacyHint', uiLang)}
          </p>
        </div>
      </div>

      <div className="modal-footer update-dialog-footer">
        <div className="update-footer-left">
          <button
            type="button"
            className="btn-secondary"
            data-testid="update-check-again-btn"
            disabled={busy}
            onClick={onCheckNow}
          >
            {tUi('update.dialog.checkAgain', uiLang)}
          </button>
          {updateState.status === 'available' && updateState.availableVersion && (
            <button
              type="button"
              className="btn-secondary"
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
          <button type="button" className="btn-secondary" disabled={installing} onClick={onClose}>
            {tUi('dialog.close', uiLang)}
          </button>
          {needsTelemetryConsent && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="update-manual-download-no-stats-btn"
              disabled={installing}
              onClick={handleManualNoStats}
            >
              {updateState.runtime === 'web'
                ? tUi('update.dialog.actionManualWebNoStats', uiLang)
                : tUi('update.dialog.actionManualDownloadNoStats', uiLang)}
            </button>
          )}
          {actionable && (
            <button
              type="button"
              className="btn-primary"
              data-testid="update-apply-btn"
              disabled={primaryBlocked}
              onClick={() =>
                onApplyUpdate({
                  allowDiscardUnsaved: confirmDiscard,
                })
              }
            >
              {primaryLabel}
            </button>
          )}
        </div>
      </div>
    </>
  );
};
