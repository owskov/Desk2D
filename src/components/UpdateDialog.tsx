import React, { useEffect, useState } from 'react';
import {
  AppLanguage,
  AppUpdateMode,
  AppUpdateState,
  ApplyAppUpdateOptions,
  DESK2D_CHANGELOG_URL_DA,
  DESK2D_CHANGELOG_URL_EN,
  hasActionableAppUpdate,
  openAllowedUpdateUrl,
  tUi,
} from '@core/index';

export interface UpdateDialogProps {
  updateState: AppUpdateState;
  uiLang: AppLanguage;
  hasUnsavedWork: boolean;
  onClose: () => void;
  onCheckNow: () => void;
  onApplyUpdate: (options?: ApplyAppUpdateOptions) => void;
  onSkipVersion: () => void;
  onChangeMode: (mode: AppUpdateMode) => void;
  onSaveAllDrawings?: () => void;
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
  onClose,
  onCheckNow,
  onApplyUpdate,
  onSkipVersion,
  onChangeMode,
  onSaveAllDrawings,
}) => {
  const isDa = uiLang === 'da';
  const notes = updateState.releaseNotes;
  const actionable = hasActionableAppUpdate(updateState);
  const busy =
    updateState.status === 'checking' ||
    updateState.status === 'downloading' ||
    updateState.status === 'installing';

  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmMultiInstance, setConfirmMultiInstance] = useState(false);

  // Reset explicit confirmations whenever unsaved state or target version changes.
  useEffect(() => {
    if (!hasUnsavedWork) setConfirmDiscard(false);
  }, [hasUnsavedWork]);
  useEffect(() => {
    setConfirmDiscard(false);
    setConfirmMultiInstance(false);
  }, [updateState.availableVersion]);

  const requiresRestartOrReload =
    updateState.runtime === 'web' ||
    updateState.updateSource === 'sw' ||
    updateState.updateSource === 'tauri-native';
  const needsDiscardConfirmation = actionable && requiresRestartOrReload && hasUnsavedWork;
  const needsMultiInstanceConfirmation =
    actionable && updateState.updateSource === 'tauri-native' && updateState.otherInstancesRunning;
  const primaryBlocked =
    busy ||
    (needsDiscardConfirmation && !confirmDiscard) ||
    (needsMultiInstanceConfirmation && !confirmMultiInstance);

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
    return updateState.error;
  })();

  const showErrorCard =
    Boolean(localizedErrorMessage) &&
    updateState.errorCode !== 'unsaved-work' &&
    updateState.errorCode !== 'other-instances';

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
            {updateState.autoUpdateDeferredReason === 'other-instances' && (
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
                  onClick={() => onSaveAllDrawings()}
                >
                  {tUi('update.dialog.saveAllBtn', uiLang)}
                </button>
              )}
            </div>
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
        {needsMultiInstanceConfirmation && (
          <div className="update-unsaved-box" role="alert" data-testid="update-multi-instance-warning">
            <p>
              {tUi('update.dialog.multiInstanceWarn', uiLang)} ({updateState.runningInstanceCount})
            </p>
            <label className="check-inline">
              <input
                type="checkbox"
                data-testid="update-confirm-multi-instance"
                checked={confirmMultiInstance}
                onChange={(e) => setConfirmMultiInstance(e.target.checked)}
              />
              <span>{tUi('update.dialog.confirmMultiInstance', uiLang)}</span>
            </label>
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

        {/* Auto-update preference right inside the dialog */}
        <div className="update-pref-box">
          <label className="check-inline">
            <input
              type="checkbox"
              data-testid="update-dialog-auto-toggle"
              checked={updateState.mode === 'auto'}
              onChange={(e) => onChangeMode(e.target.checked ? 'auto' : 'notify')}
            />
            <span>{tUi('update.dialog.autoToggle', uiLang)}</span>
          </label>
          <p className="prop-hint" style={{ margin: '4px 0 0' }}>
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
          <button type="button" className="btn-secondary" onClick={onClose}>
            {tUi('dialog.close', uiLang)}
          </button>
          {actionable && (
            <button
              type="button"
              className="btn-primary"
              data-testid="update-apply-btn"
              disabled={primaryBlocked}
              onClick={() =>
                onApplyUpdate({
                  allowDiscardUnsaved: confirmDiscard,
                  allowMultipleInstances: confirmMultiInstance,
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
