// Desk2D — desk2d.com
// Consent-gated first-party analytics & cookie preferences manager.
// Zero tracking requests and zero analytics cookies before explicit user consent.
(() => {
  'use strict';

  const CONSENT_COOKIE = 'd2d_consent';
  const SID_COOKIE = 'd2d_sid';
  const NOTRACK_COOKIE = 'd2d_notrack';
  const CONSENT_MAX_AGE = 180 * 24 * 60 * 60; // 180 days
  const SID_MAX_AGE = 30 * 60; // 30 minutes sliding session

  const banner = document.querySelector('[data-cookie-banner]');
  const dialog = document.querySelector('dialog.cookie-dialog');
  const toggle = document.getElementById('cookie-analytics-toggle');
  const statusEl = document.querySelector('[data-cookie-status]');
  const endpoint = banner?.dataset.trackEndpoint || '/api/track';
  const cfToken = (banner?.dataset.cfToken || '').trim();
  // The primary language subtag of the page (en, da, tr, zh-Hans → zh, pt-BR → pt). The endpoint keeps only known values.
  const pageLang = String(document.documentElement.lang || 'en').toLowerCase().split('-')[0] || 'en';

  const secureFlag = window.location.protocol === 'https:' ? '; Secure' : '';

  const readCookie = (name) => {
    const prefix = `${name}=`;
    const parts = document.cookie ? document.cookie.split('; ') : [];
    for (const part of parts) {
      if (part.startsWith(prefix)) return decodeURIComponent(part.slice(prefix.length));
    }
    return '';
  };

  const writeCookie = (name, value, maxAge) => {
    const agePart = typeof maxAge === 'number' ? `; Max-Age=${maxAge}` : '';
    document.cookie = `${name}=${encodeURIComponent(value)}${agePart}; Path=/; SameSite=Lax${secureFlag}`;
  };

  const deleteCookie = (name) => {
    document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax${secureFlag}`;
  };

  const parseNoTrack = (raw) => {
    if (!raw) return null;
    const cleaned = String(raw).replace(/^[?#]+/, '');
    if (!cleaned) return null;
    const queryPart = cleaned.includes('?') ? cleaned.slice(cleaned.indexOf('?') + 1) : cleaned;
    let out = null;
    try {
      const params = new URLSearchParams(queryPart);
      for (const [k, v] of params.entries()) {
        if (k.trim().toLowerCase() !== 'notrack') continue;
        const val = v.trim().toLowerCase();
        if (val === '' || val === '1' || val === 'true' || val === 'yes' || val === 'on') out = true;
        else if (val === '0' || val === 'false' || val === 'no' || val === 'off') out = false;
      }
    } catch {
      return null;
    }
    return out;
  };

  const resolveNoTrackSuppressed = () => {
    if (navigator?.webdriver === true) return true;
    const fromSearch = parseNoTrack(window.location?.search);
    const fromHash = fromSearch === null ? parseNoTrack(window.location?.hash) : null;
    const explicit = fromSearch !== null ? fromSearch : fromHash;
    if (explicit === true) {
      writeCookie(NOTRACK_COOKIE, '1');
      deleteCookie(SID_COOKIE);
      return true;
    }
    if (explicit === false) {
      deleteCookie(NOTRACK_COOKIE);
      return false;
    }
    return readCookie(NOTRACK_COOKIE) === '1';
  };

  const noTrackSuppressed = resolveNoTrackSuppressed();

  const getConsent = () => {
    const raw = readCookie(CONSENT_COOKIE);
    if (raw === 'analytics:1') return 'accepted';
    if (raw === 'analytics:0') return 'declined';
    return 'pending';
  };

  const randomHex = (bytes) => {
    const arr = new Uint8Array(bytes);
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      window.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  };

  const ensureSessionId = () => {
    let sid = readCookie(SID_COOKIE);
    if (!/^[a-f0-9]{16}$/i.test(sid)) sid = randomHex(8);
    writeCookie(SID_COOKIE, sid, SID_MAX_AGE);
    return sid;
  };

  let analyticsActive = false;
  let cfLoaded = false;

  const sendEvent = (eventName, label = '') => {
    if (noTrackSuppressed || !analyticsActive) return;
    const sid = ensureSessionId();
    const payload = JSON.stringify({
      event: eventName,
      path: window.location.pathname,
      lang: pageLang,
      label: String(label || '').slice(0, 80),
      referrer: document.referrer || '',
      sid,
      vw: window.innerWidth || 0,
    });
    if (navigator.sendBeacon) {
      try {
        const blob = new Blob([payload], { type: 'application/json' });
        if (navigator.sendBeacon(endpoint, blob)) return;
      } catch {
        // Fallback below
      }
    }
    try {
      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
        credentials: 'omit',
      }).catch(() => {});
    } catch {
      // Never disturb page UX
    }
  };

  const loadOptionalCloudflareBeacon = () => {
    if (cfLoaded || !cfToken) return;
    cfLoaded = true;
    const s = document.createElement('script');
    s.defer = true;
    s.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    s.setAttribute('data-cf-beacon', JSON.stringify({ token: cfToken }));
    document.head.appendChild(s);
  };

  const updateStatusUi = (state) => {
    if (toggle) toggle.checked = state === 'accepted';
    if (!statusEl) return;
    const msg = state === 'accepted'
      ? statusEl.dataset.msgAccepted
      : (state === 'declined' ? statusEl.dataset.msgDeclined : statusEl.dataset.msgPending);
    if (msg) statusEl.textContent = msg;
    statusEl.dataset.state = state;
  };

  const activateAnalytics = (sendConsentEvent) => {
    if (noTrackSuppressed) return;
    analyticsActive = true;
    loadOptionalCloudflareBeacon();
    if (sendConsentEvent) sendEvent('consent_accept', pageLang);
    sendEvent('pageview');
  };

  const applyChoice = (accepted) => {
    writeCookie(CONSENT_COOKIE, accepted ? 'analytics:1' : 'analytics:0', CONSENT_MAX_AGE);
    if (banner) banner.hidden = true;
    if (accepted) {
      const wasActive = analyticsActive;
      updateStatusUi('accepted');
      if (!wasActive) activateAnalytics(true);
    } else {
      analyticsActive = false;
      deleteCookie(SID_COOKIE);
      updateStatusUi('declined');
    }
  };

  // Track declarative CTA/YouTube/language clicks only when consent is granted
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-track-event]');
    if (!el || !analyticsActive) return;
    const ev = el.dataset.trackEvent;
    const lbl = el.dataset.trackLabel || el.getAttribute('href') || '';
    if (ev) sendEvent(ev, lbl);
  });

  // Banner buttons
  if (banner) {
    banner.querySelectorAll('[data-consent-accept]').forEach((btn) => {
      btn.addEventListener('click', () => applyChoice(true));
    });
    banner.querySelectorAll('[data-consent-decline]').forEach((btn) => {
      btn.addEventListener('click', () => applyChoice(false));
    });
  }

  // Cookie settings dialog (re-openable from footer & /cookies/ page)
  if (dialog && typeof dialog.showModal === 'function') {
    let opener = null;
    document.querySelectorAll('[data-cookie-settings-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        opener = btn;
        if (toggle) toggle.checked = getConsent() === 'accepted';
        dialog.showModal();
      });
    });
    dialog.querySelectorAll('[data-cookie-settings-save]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyChoice(Boolean(toggle && toggle.checked));
        dialog.close();
      });
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      if (opener) opener.focus();
    });
  }

  // Initialize from saved preference
  const initial = getConsent();
  updateStatusUi(initial);
  if (initial === 'accepted') {
    if (banner) banner.hidden = true;
    activateAnalytics(false);
  } else if (initial === 'declined') {
    if (banner) banner.hidden = true;
  } else if (banner) {
    banner.hidden = false;
  }
})();
