// Desk2D Feedback page controller (strictly loaded on /feedback/ and /da/feedback/ only).
// Zero cookies, zero web storage, zero third-party requests. Network POST happens ONLY on explicit Submit.
(() => {
  const root = document.getElementById('feedback-app');
  if (!root) return;

  const MAX_FILES = 5;
  const MAX_BYTES = 14 * 1024 * 1024;
  const MAX_DESC_CHARS = 10_000;
  const ALLOWED_EXTS = new Set([
    '.zip', '.f2d', '.dwg', '.dxf', '.dwt', '.svg', '.pdf',
    '.png', '.jpg', '.jpeg', '.webp', '.txt', '.json', '.log',
  ]);
  const PREVIEW_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
  const IMAGE_MIME_TO_EXT = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/bmp': '.bmp',
    'image/x-ms-bmp': '.bmp',
    'image/svg+xml': '.svg',
  };

  const form = document.getElementById('fb-form');
  const modeBtns = Array.from(root.querySelectorAll('[data-fb-mode]'));
  const bugChipsWrap = document.getElementById('fb-chips-bug');
  const featChipsWrap = document.getElementById('fb-chips-feature');
  const descLabel = document.getElementById('fb-desc-label');
  const descInput = document.getElementById('fb-desc');
  const emailInput = document.getElementById('fb-email');
  const hpInput = document.getElementById('fb-hp');
  const dropZone = document.getElementById('fb-drop');
  const fileInput = document.getElementById('fb-file-input');
  const fileList = document.getElementById('fb-file-list');
  const sizeBadge = document.getElementById('fb-size-badge');
  const diagCheck = document.getElementById('fb-diag-check');
  const diagPre = document.getElementById('fb-diag-pre');
  const submitBtn = document.getElementById('fb-submit');
  const downloadZipBtn = document.getElementById('fb-download-zip');
  const errBox = document.getElementById('fb-error');
  const successCard = document.getElementById('fb-success');
  const successRef = document.getElementById('fb-success-ref');
  const anotherBtn = document.getElementById('fb-another');
  const fallbackCard = document.getElementById('fb-fallback');
  const fallbackMsg = document.getElementById('fb-fallback-msg');
  const fallbackDownloadBtn = document.getElementById('fb-fallback-download');
  const fallbackCopyBtn = document.getElementById('fb-fallback-copy');

  const ds = root.dataset;
  // Ensure fallbackCard and errBox are siblings of form/successCard so hiding form on partial HTTP 200 never hides them
  if (fallbackCard && form && successCard && form.contains(fallbackCard) && successCard.parentElement) {
    successCard.insertAdjacentElement('afterend', fallbackCard);
  }
  if (errBox && form && fallbackCard && form.contains(errBox) && fallbackCard.parentElement) {
    fallbackCard.insertAdjacentElement('afterend', errBox);
  }
  let mode = window.location.hash === '#feature' ? 'feature' : 'bug';
  let selectedCategory = mode === 'bug' ? 'dwg-dxf-import' : 'cad-command';
  /** @type {File[]} */
  let attachedFiles = [];
  /** @type {Map<File, string>} */
  const previewUrls = new Map();
  let pasteFlashTimer = null;
  let lastFallbackSummary = '';
  let lastSubmittedSnapshot = null;
  const copyBtnDefaultLabel = fallbackCopyBtn ? fallbackCopyBtn.textContent : '';
  let copyResetTimer = null;

  const formatBytes = (n) => {
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  };

  const extOf = (name) => {
    const idx = name.lastIndexOf('.');
    return idx > 0 ? name.slice(idx).toLowerCase() : '';
  };

  const pad2 = (n) => String(n).padStart(2, '0');

  const extForImageMime = (mime) => {
    const norm = String(mime || '').split(';')[0].trim().toLowerCase();
    if (IMAGE_MIME_TO_EXT[norm]) return IMAGE_MIME_TO_EXT[norm];
    if (norm.startsWith('image/')) {
      const sub = norm.slice(6);
      if (/^[a-z0-9]{2,5}$/.test(sub)) return `.${sub}`;
    }
    return '.png';
  };

  const isPreviewableImage = (file) => {
    if (!file) return false;
    const ext = extOf(file.name || '');
    if (PREVIEW_IMAGE_EXTS.has(ext)) return true;
    const mime = String(file.type || '').split(';')[0].trim().toLowerCase();
    return mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp';
  };

  const formatPastedScreenshotName = (mime, takenNames, now = new Date()) => {
    const ext = extForImageMime(mime);
    const stamp =
      `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-` +
      `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
    const base = `pasted-screenshot-${stamp}`;
    let candidate = `${base}${ext}`;
    let suffix = 2;
    while (takenNames.has(candidate.toLowerCase())) {
      candidate = `${base}-${suffix}${ext}`;
      suffix++;
    }
    takenNames.add(candidate.toLowerCase());
    return candidate;
  };

  const extractClipboardImages = (clipboardData) => {
    if (!clipboardData) return [];
    const taken = new Set(attachedFiles.map((f) => String(f.name || '').toLowerCase()));
    const now = new Date();
    const out = [];
    const items = clipboardData.items;
    if (items && items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item || item.kind !== 'file') continue;
        const mime = String(item.type || '').trim().toLowerCase();
        if (!mime.startsWith('image/')) continue;
        const blob = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
        if (!blob) continue;
        const resolvedMime = mime || String(blob.type || 'image/png').toLowerCase();
        const name = formatPastedScreenshotName(resolvedMime, taken, now);
        out.push(new File([blob], name, { type: resolvedMime }));
      }
      return out;
    }
    const files = clipboardData.files;
    if (files && files.length > 0) {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (!file) continue;
        const mime = String(file.type || '').trim().toLowerCase();
        if (!mime.startsWith('image/')) continue;
        const name = formatPastedScreenshotName(mime, taken, now);
        out.push(new File([file], name, { type: mime }));
      }
    }
    return out;
  };

  const revokeUnusedPreviewUrls = () => {
    if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
    const active = new Set(attachedFiles);
    for (const [file, url] of previewUrls.entries()) {
      if (!active.has(file)) {
        URL.revokeObjectURL(url);
        previewUrls.delete(file);
      }
    }
  };

  const revokeAllPreviewUrls = () => {
    if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') {
      previewUrls.clear();
      return;
    }
    for (const url of previewUrls.values()) {
      URL.revokeObjectURL(url);
    }
    previewUrls.clear();
  };

  const sanitizeName = (raw) =>
    String(raw || 'file.bin').split(/[\\/]/).pop().replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 96) || 'file.bin';

  const collectBrowserDiagnostics = () => ({
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    source: 'website',
    pageLang: document.documentElement.lang || 'en',
    appVersion: ds.version || '1.0.0',
    environment: {
      userAgent: (navigator.userAgent || 'unknown').slice(0, 220),
      platform: navigator.platform || 'unknown',
      language: navigator.language || 'unknown',
      screen: `${screen.width}x${screen.height}`,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      dpr: window.devicePixelRatio || 1,
    },
  });

  // Pure-JS PKZIP (Store method 0) — zero external dependencies
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (bytes) => {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const makeZip = (entries) => {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = (Math.max(0, now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const local = [];
    const central = [];
    let offset = 0;
    for (const entry of entries) {
      const name = enc.encode(entry.name);
      const data = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
      const crc = crc32(data);
      const lh = new Uint8Array(30);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      local.push(lh, name, data);

      const cd = new Uint8Array(46);
      const cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, offset, true);
      central.push(cd, name);
      offset += 30 + name.length + data.length;
    }
    const centralSize = central.reduce((s, c) => s + c.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    const out = new Uint8Array(offset + centralSize + 22);
    let pos = 0;
    for (const part of [...local, ...central, eocd]) {
      out.set(part, pos);
      pos += part.length;
    }
    return out;
  };

  const showError = (msg) => {
    if (!msg) {
      errBox.textContent = '';
      errBox.hidden = true;
      return;
    }
    errBox.textContent = msg;
    errBox.hidden = false;
    if (typeof errBox.scrollIntoView === 'function') {
      errBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const deriveTitle = (desc, category = selectedCategory, currentMode = mode) => {
    const first = String(desc || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
    const sent = first.split(/(?<=[.!?])\s+/)[0] || first;
    return sent ? (sent.length > 84 ? `${sent.slice(0, 83)}…` : sent) : `${category} ${currentMode}`;
  };

  const updateDiagnosticsPreview = () => {
    diagPre.textContent = JSON.stringify(collectBrowserDiagnostics(), null, 2);
  };

  const updateFilesUi = () => {
    revokeUnusedPreviewUrls();
    fileList.innerHTML = '';
    let total = 0;
    attachedFiles.forEach((f, idx) => {
      total += f.size;
      const li = document.createElement('li');
      li.className = 'fb-file-item';
      const info = document.createElement('span');
      info.className = 'fb-file-info';
      if (isPreviewableImage(f) && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        let thumbUrl = previewUrls.get(f);
        if (!thumbUrl) {
          thumbUrl = URL.createObjectURL(f);
          previewUrls.set(f, thumbUrl);
        }
        const img = document.createElement('img');
        img.className = 'fb-file-thumb';
        img.src = thumbUrl;
        img.alt = '';
        img.width = 40;
        img.height = 30;
        info.appendChild(img);
      }
      const meta = document.createElement('span');
      meta.className = 'mono fb-file-name';
      meta.textContent = `${f.name} (${formatBytes(f.size)})`;
      info.appendChild(meta);
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'fb-file-rm';
      rm.setAttribute('aria-label', `${ds.removeAria || 'Remove'} ${f.name}`);
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        attachedFiles.splice(idx, 1);
        updateFilesUi();
      });
      li.append(info, rm);
      fileList.appendChild(li);
    });
    fileList.hidden = attachedFiles.length === 0;
    sizeBadge.textContent = total > 0 ? `${attachedFiles.length}/${MAX_FILES} · ${formatBytes(total)}` : '0 B';
  };

  const addFiles = (incoming) => {
    showError('');
    for (const f of Array.from(incoming || [])) {
      if (attachedFiles.length >= MAX_FILES) {
        showError(ds.errTooMany || 'Too many files.');
        break;
      }
      const ext = extOf(f.name);
      if (!ALLOWED_EXTS.has(ext)) {
        showError(`${ds.errBadType || 'Unsupported file type.'} (${ext || f.name})`);
        continue;
      }
      if (f.size <= 0) {
        showError(`"${f.name}" is empty (0 B) and cannot be uploaded.`);
        continue;
      }
      const curTotal = attachedFiles.reduce((s, x) => s + x.size, 0);
      if (curTotal + f.size > MAX_BYTES) {
        showError(ds.errTooLarge || 'Files exceed 14 MB.');
        continue;
      }
      attachedFiles.push(f);
    }
    updateFilesUi();
  };

  const syncChips = () => {
    bugChipsWrap.hidden = mode !== 'bug';
    featChipsWrap.hidden = mode !== 'feature';
    const activeWrap = mode === 'bug' ? bugChipsWrap : featChipsWrap;
    const chips = Array.from(activeWrap.querySelectorAll('[data-fb-cat]'));
    if (!chips.some((b) => b.dataset.fbCat === selectedCategory) && chips[0]) {
      selectedCategory = chips[0].dataset.fbCat;
    }
    for (const b of root.querySelectorAll('[data-fb-cat]')) {
      const on = b.dataset.fbCat === selectedCategory && !b.parentElement.hidden;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    }
  };

  const setMode = (next) => {
    mode = next === 'feature' ? 'feature' : 'bug';
    for (const btn of modeBtns) {
      const on = btn.dataset.fbMode === mode;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    descLabel.textContent = mode === 'bug' ? ds.descLabelBug : ds.descLabelFeature;
    descInput.placeholder = mode === 'bug' ? ds.descPlaceholderBug : ds.descPlaceholderFeature;
    submitBtn.textContent = mode === 'bug' ? ds.submitBug : ds.submitFeature;
    if (diagCheck) diagCheck.checked = mode === 'bug';
    syncChips();
    showError('');
    fallbackCard.hidden = true;
    lastFallbackSummary = '';
    lastSubmittedSnapshot = null;
  };

  for (const btn of modeBtns) {
    btn.addEventListener('click', () => setMode(btn.dataset.fbMode));
  }
  for (const chip of root.querySelectorAll('[data-fb-cat]')) {
    chip.addEventListener('click', () => {
      selectedCategory = chip.dataset.fbCat;
      syncChips();
    });
  }

  dropZone.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('is-over');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('is-over'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('is-over');
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });
  fileInput.addEventListener('change', () => {
    addFiles(fileInput.files);
    fileInput.value = '';
  });

  // Direct Ctrl+V clipboard screenshot paste while the feedback form is active.
  // Leaves plain text pasting into description/email fields untouched.
  document.addEventListener('paste', (e) => {
    if (!form || form.hidden) return;
    const pastedImages = extractClipboardImages(e.clipboardData);
    if (pastedImages.length === 0) return;
    e.preventDefault();
    addFiles(pastedImages);
    if (dropZone) {
      dropZone.classList.add('is-over');
      if (pasteFlashTimer) clearTimeout(pasteFlashTimer);
      pasteFlashTimer = setTimeout(() => {
        dropZone.classList.remove('is-over');
        pasteFlashTimer = null;
      }, 350);
    }
  });

  window.addEventListener('pagehide', () => {
    if (pasteFlashTimer) {
      clearTimeout(pasteFlashTimer);
      pasteFlashTimer = null;
    }
    revokeAllPreviewUrls();
  });

  const captureFormSnapshot = () => ({
    mode,
    category: selectedCategory,
    desc: descInput.value.replace(/\r\n/g, '\n').trim(),
    email: emailInput.value.trim(),
    diag: diagCheck.checked ? collectBrowserDiagnostics() : null,
    files: attachedFiles.slice(),
  });

  const buildReportSummary = (snapshot = null) => {
    const snap = snapshot || captureFormSnapshot();
    const desc = snap.desc;
    const title = deriveTitle(desc, snap.category, snap.mode);
    const diag = snap.diag;
    const email = snap.email;
    const files = snap.files;
    const createdAt = new Date().toISOString();
    const summaryLines = [
      `# [${snap.mode === 'bug' ? 'Bug Report' : 'Feature Request'}] ${title}`,
      '',
      `- **Type:** ${snap.mode}`,
      `- **Category:** ${snap.category}`,
      `- **Source:** website`,
      `- **Submitted:** ${createdAt}`,
      ...(email ? [`- **Contact:** ${email}`] : []),
      '',
      '## Description',
      desc || '(none)',
      '',
    ];
    if (files.length) {
      summaryLines.push('## Attached Files');
      for (const f of files) summaryLines.push(`- \`${f.name}\` (${formatBytes(f.size)})`);
      summaryLines.push('');
    }
    if (diag) {
      summaryLines.push('## Browser & OS Metadata', '```json', JSON.stringify(diag, null, 2), '```', '');
    }
    const summaryMd = summaryLines.join('\n');
    const reportJson = JSON.stringify({
      kind: snap.mode, category: snap.category, title, description: desc,
      contactEmail: email || null, source: 'website', createdAt,
      files: files.map((f) => ({ name: f.name, size: f.size })),
    }, null, 2);
    return { snap, createdAt, summaryMd, reportJson };
  };

  const buildLocalBundle = async (snapshot = null) => {
    const { snap, createdAt, summaryMd, reportJson } = buildReportSummary(snapshot);
    const entries = [
      { name: 'summary.md', data: summaryMd },
      { name: 'report.json', data: reportJson },
    ];
    if (snap.diag) entries.push({ name: 'diagnostics.json', data: JSON.stringify(snap.diag, null, 2) });
    for (let i = 0; i < snap.files.length; i++) {
      const f = snap.files[i];
      const bytes = new Uint8Array(await f.arrayBuffer());
      entries.push({ name: `attachment-${i + 1}-${sanitizeName(f.name)}`, data: bytes });
    }
    const zipBytes = makeZip(entries);
    const stamp = createdAt.replace(/[:.]/g, '-').slice(0, 19);
    return { fileName: `Desk2D-${snap.mode}-${stamp}.zip`, zipBytes, summaryMd };
  };

  const triggerDownload = (bytes, fileName) => {
    const blob = new Blob([bytes], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  downloadZipBtn.addEventListener('click', async () => {
    showError('');
    try {
      const b = await buildLocalBundle();
      triggerDownload(b.zipBytes, b.fileName);
    } catch {
      showError('Could not read one or more attached files to build the ZIP bundle. Remove unreadable files or copy your report text manually.');
    }
  });

  fallbackDownloadBtn.addEventListener('click', async () => {
    showError('');
    try {
      const b = await buildLocalBundle(lastSubmittedSnapshot);
      triggerDownload(b.zipBytes, b.fileName);
    } catch {
      showError('Could not read one or more attached files to build the ZIP bundle. Use "Copy summary" instead.');
    }
  });

  fallbackCopyBtn.addEventListener('click', async () => {
    showError('');
    try {
      const text = lastFallbackSummary || buildReportSummary(lastSubmittedSnapshot).summaryMd;
      await navigator.clipboard.writeText(text);
      if (copyResetTimer) clearTimeout(copyResetTimer);
      fallbackCopyBtn.textContent = ds.copiedSummaryBtn || 'Copied ✓';
      copyResetTimer = setTimeout(() => {
        fallbackCopyBtn.textContent = copyBtnDefaultLabel;
        copyResetTimer = null;
      }, 2200);
    } catch {
      showError('Could not copy to the clipboard — download the ZIP bundle or copy your report text manually.');
    }
  });

  anotherBtn.addEventListener('click', () => {
    form.reset();
    attachedFiles = [];
    lastFallbackSummary = '';
    lastSubmittedSnapshot = null;
    updateFilesUi();
    successCard.hidden = true;
    fallbackCard.hidden = true;
    showError('');
    form.hidden = false;
    setMode(mode);
  });

  const showFallbackForSnapshot = (snapshot, msg) => {
    lastSubmittedSnapshot = snapshot;
    lastFallbackSummary = buildReportSummary(snapshot).summaryMd;
    fallbackMsg.textContent = msg;
    fallbackCard.hidden = false;
    if (typeof fallbackCard.scrollIntoView === 'function') {
      fallbackCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('');
    fallbackCard.hidden = true;

    const snapshot = captureFormSnapshot();
    if (!snapshot.desc) {
      showError(ds.errEmpty || 'Please write a short description.');
      descInput.focus();
      return;
    }
    if (snapshot.desc.length > MAX_DESC_CHARS) {
      showError(`Description exceeds the ${MAX_DESC_CHARS}-character limit (${snapshot.desc.length} characters). Please shorten it or download the local ZIP bundle instead.`);
      descInput.focus();
      return;
    }

    const fd = new FormData();
    fd.append('kind', snapshot.mode);
    fd.append('category', snapshot.category);
    // Let the server redact the full untruncated first line of description BEFORE deriving/truncating any public title
    fd.append('description', snapshot.desc);
    fd.append('source', 'website');
    fd.append('website', hpInput ? hpInput.value : '');
    if (snapshot.email) fd.append('contactEmail', snapshot.email);
    if (snapshot.diag) fd.append('diagnostics', JSON.stringify(snapshot.diag));
    for (const f of snapshot.files) fd.append('file', f, f.name);

    submitBtn.disabled = true;
    submitBtn.textContent = ds.submitting || 'Sending…';
    try {
      const res = await fetch('/api/feedback', { method: 'POST', body: fd });
      const ct = res.headers.get('content-type') || '';
      const payload = ct.includes('application/json') ? await res.json() : null;
      if (res.ok && payload && payload.ok === true) {
        form.hidden = true;
        successRef.textContent = payload.id || 'D2D-RECEIVED';
        successCard.hidden = false;
        if (payload.partial || payload.fallback) {
          showFallbackForSnapshot(snapshot, payload.warning || payload.error || ds.errNetwork);
        }
      } else if (res.status === 404 || res.status === 405 || res.status === 502 || res.status === 503 || payload?.fallback) {
        showFallbackForSnapshot(snapshot, (payload && (payload.warning || payload.error)) || ds.errNetwork);
      } else {
        showError((payload && payload.error) || `HTTP ${res.status}`);
      }
    } catch {
      showFallbackForSnapshot(snapshot, ds.errNetwork);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = mode === 'bug' ? ds.submitBug : ds.submitFeature;
    }
  });

  updateDiagnosticsPreview();
  updateFilesUi();
  setMode(mode);
})();
