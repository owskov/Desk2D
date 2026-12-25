/// <reference types="vite/client" />
import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import {
  buildCrashReportMeta,
  buildLocalDiagnosticReport,
  copyLocalDiagnosticReport,
  detectRuntimeMode,
  downloadLocalDiagnosticReport,
  installGlobalDiagnosticHandlers,
  recordDiagnosticEvent,
  sanitizeDiagnosticText,
  setDiagnosticClientLineProvider,
  submitFeedbackMultipart,
} from './libs/core/diagnostics';
import { collectClientIdentity, formatClientIdLine, probeSwBuildStatus } from './libs/core/clientIdentity';
import { initServiceWorkerUpdates, setSwUpdateMode, setSwUpdateTelemetryConsent } from './libs/core/swUpdate';
import {
  getDefaultAppUpdateMode,
  readAppUpdateMode,
  readUpdateTelemetryConsent,
  resolveEffectiveAppUpdateMode,
} from './libs/core/appPreferences';
import { appLanguageTag, loadAppLanguage, readAppLanguage, trUi, trFmt } from './libs/core/i18n';
import { readStartupPreferences } from './libs/core/startupPreferences';
import { rememberLanguageForOffline } from './libs/core/localeOffline';
import './styles.css';

installGlobalDiagnosticHandlers();
// Crash reports carry the same one-line client ID as the feedback dialog (no personal data).
setDiagnosticClientLineProvider(() => formatClientIdLine(collectClientIdentity()));

interface AppErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string;
  actionStatus: string;
  reportState: 'idle' | 'sending' | 'sent' | 'failed';
}

function toSafeError(thrown: unknown): Error {
  if (thrown instanceof Error) return thrown;
  if (typeof thrown === 'string' && thrown.trim()) return new Error(thrown);
  if (thrown && typeof thrown === 'object' && typeof (thrown as { message?: unknown }).message === 'string') {
    const rec = thrown as { name?: unknown; message: string };
    const e = new Error(rec.message);
    if (typeof rec.name === 'string' && rec.name.trim()) e.name = rec.name;
    return e;
  }
  return new Error('Unexpected application error');
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  AppErrorBoundaryState
> {
  private statusTimer: number | null = null;
  private isUnmounted = false;

  override state: AppErrorBoundaryState = {
    hasError: false,
    error: null,
    componentStack: '',
    actionStatus: '',
    reportState: 'idle',
  };

  static getDerivedStateFromError(error: unknown): Partial<AppErrorBoundaryState> {
    return { hasError: true, error: toSafeError(error) };
  }

  override componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    const normalized = toSafeError(error);
    const compStack = info?.componentStack || '';
    this.setState({ hasError: true, error: normalized, componentStack: compStack });
    recordDiagnosticEvent(
      'react-boundary',
      normalized.message || 'Unexpected React render error',
      normalized.stack || compStack || undefined,
    );
  }

  override componentWillUnmount(): void {
    this.isUnmounted = true;
    if (this.statusTimer !== null) {
      window.clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
  }

  private setTemporaryStatus(msg: string): void {
    if (this.isUnmounted) return;
    if (this.statusTimer !== null) {
      window.clearTimeout(this.statusTimer);
    }
    this.setState({ actionStatus: msg });
    this.statusTimer = window.setTimeout(() => {
      this.statusTimer = null;
      if (!this.isUnmounted) {
        this.setState({ actionStatus: '' });
      }
    }, 3000);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleDownload = (): void => {
    const lang = readAppLanguage();
    const ok = downloadLocalDiagnosticReport(this.state.error, this.state.componentStack);
    this.setTemporaryStatus(
      ok
        ? trUi('Downloaded local diagnostic JSON.', lang)
        : trUi('Download blocked by browser — try Copy Diagnostics instead.', lang),
    );
  };

  /** Only runs on an explicit user click: sends the scrubbed, drawing-free crash summary to desk2d.com. */
  private handleSendReport = (): void => {
    if (this.state.reportState === 'sending' || this.state.reportState === 'sent') return;
    const lang = readAppLanguage();
    this.setState({ reportState: 'sending' });
    const report = buildLocalDiagnosticReport(this.state.error, this.state.componentStack);
    void submitFeedbackMultipart({ meta: buildCrashReportMeta(report), diagnostics: report })
      .then((res) => {
        if (this.isUnmounted) return;
        if (res.ok) {
          this.setState({ reportState: 'sent', actionStatus: trUi('Error report sent — thank you. You can reload now.', lang) });
        } else {
          this.setState({ reportState: 'failed' });
          this.setTemporaryStatus(
            trFmt(
              'Could not send the report ({reason}). Use Download Diagnostics JSON and attach it to a GitHub issue instead.',
              { reason: res.error || trUi('server unavailable', lang) },
              lang,
            ),
          );
        }
      })
      .catch(() => {
        if (this.isUnmounted) return;
        this.setState({ reportState: 'failed' });
        this.setTemporaryStatus(trUi('Could not send the report — you appear to be offline. Try Download Diagnostics JSON instead.', lang));
      });
  };

  private handleCopy = (): void => {
    const lang = readAppLanguage();
    void copyLocalDiagnosticReport(this.state.error, this.state.componentStack).then((ok) => {
      this.setTemporaryStatus(
        ok
          ? trUi('Copied local diagnostics to clipboard.', lang)
          : trUi('Clipboard unavailable in this browser context — try Download Diagnostics JSON.', lang),
      );
    });
  };

  override render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    const lang = readAppLanguage();
    const safeMsg = sanitizeDiagnosticText(this.state.error?.message || trUi('Unknown error', lang), 800);
    return (
      <div
        role="alert"
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#11161d',
          color: '#e6edf3',
          fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
          padding: 24,
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            maxWidth: 560,
            width: '100%',
            background: '#18202b',
            border: '1px solid #2d3a4b',
            borderRadius: 10,
            padding: 24,
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45)',
          }}
        >
          <h1 style={{ margin: '0 0 10px', fontSize: 20, fontWeight: 600 }}>
            {trUi('Desk2D encountered an unexpected error', lang)}
          </h1>
          <p style={{ margin: '0 0 16px', fontSize: 14, lineHeight: 1.5, color: '#b9c6d6' }}>
            {trUi('Your autosaved drawings remain stored locally in your browser. Reload to restore your workspace. You can help fix this by sending an error report: it contains a privacy-scrubbed technical summary (error, browser/OS info, recent app events) and no drawing data or file names. Nothing is sent unless you click Send Error Report.', lang)}
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
            <button
              type="button"
              onClick={this.handleReload}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: 'none',
                background: '#2563eb',
                color: '#ffffff',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {trUi('Reload Desk2D', lang)}
            </button>
            <button
              type="button"
              data-testid="crash-send-report"
              onClick={this.handleSendReport}
              disabled={this.state.reportState === 'sending' || this.state.reportState === 'sent'}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid #3b82f6',
                background: '#1e3a5f',
                color: '#e6edf3',
                fontWeight: 600,
                cursor: this.state.reportState === 'sending' || this.state.reportState === 'sent' ? 'default' : 'pointer',
              }}
            >
              {this.state.reportState === 'sending'
                ? trUi('Sending…', lang)
                : this.state.reportState === 'sent'
                  ? trUi('Report Sent ✓', lang)
                  : trUi('Send Error Report', lang)}
            </button>
            <button
              type="button"
              onClick={this.handleDownload}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid #3b4a5e',
                background: '#222d3b',
                color: '#e6edf3',
                cursor: 'pointer',
              }}
            >
              {trUi('Download Diagnostics JSON', lang)}
            </button>
            <button
              type="button"
              onClick={this.handleCopy}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid #3b4a5e',
                background: '#222d3b',
                color: '#e6edf3',
                cursor: 'pointer',
              }}
            >
              {trUi('Copy Diagnostics', lang)}
            </button>
          </div>
          <p
            role="status"
            aria-live="polite"
            style={{
              margin: this.state.actionStatus ? '0 0 12px' : 0,
              minHeight: this.state.actionStatus ? 18 : 0,
              fontSize: 12,
              color: '#93c5fd',
            }}
          >
            {this.state.actionStatus}
          </p>
          <details style={{ fontSize: 12, color: '#9fb0c3' }}>
            <summary style={{ cursor: 'pointer', marginBottom: 8 }}>{trUi('Technical error summary', lang)}</summary>
            <pre
              style={{
                margin: 0,
                padding: 10,
                borderRadius: 6,
                background: '#0d1117',
                overflowX: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {safeMsg}
            </pre>
          </details>
        </div>
      </div>
    );
  }
}

const initialUiLang = readStartupPreferences().language;
const STARTUP_LANGUAGE_CEILING_MS = 15_000;
if (typeof document !== 'undefined') {
  document.documentElement.lang = appLanguageTag(initialUiLang);
}

const mountApp = () => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </React.StrictMode>,
  );
};

// Mount once the chosen language is loaded (English is in the main bundle; others are their own chunk), so the
// first screen is already in that language: no English first. Offline with a language never stored the load fails
// at once and the app opens in English with a notice (App.tsx). The long ceiling only guards a stalled connection.
void Promise.race([
  loadAppLanguage(initialUiLang),
  new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), STARTUP_LANGUAGE_CEILING_MS)),
]).finally(mountApp);

// Register offline PWA service worker ONLY in standalone web production builds
// (never interferes with Vite HMR in dev or Tauri WebView2 native desktop runtime)
if (
  import.meta.env.PROD &&
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator &&
  !(typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window)
) {
  window.addEventListener('load', () => {
    const runtime = detectRuntimeMode();
    const consent = readUpdateTelemetryConsent();
    setSwUpdateTelemetryConsent(consent);
    setSwUpdateMode(
      resolveEffectiveAppUpdateMode(
        readAppUpdateMode(getDefaultAppUpdateMode(runtime, consent)),
        consent,
      ),
    );
    initServiceWorkerUpdates();
    // Have the Service Worker keep this language (UI and F1 Help) for use without an internet connection.
    void rememberLanguageForOffline(readStartupPreferences().language);
    // Remember the Service Worker build state for a later crash report (local message, no network).
    window.setTimeout(() => void probeSwBuildStatus(), 5000);
  });
}
