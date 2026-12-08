// Desk2D — desk2d.com
// Progressive enhancement only. No cookies, no storage, no network requests beyond same-origin media.
(() => {
  'use strict';

  document.documentElement.classList.add('js');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ---- Section menu (tablets/phones): close on jump, Escape, outside click, and focus leaving menu ----
  const menu = document.querySelector('.topbar__menu');
  if (menu) {
    menu.addEventListener('click', (e) => { if (e.target.closest('a')) menu.open = false; });
    menu.addEventListener('focusout', (e) => {
      if (!menu.open) return;
      if (e.relatedTarget && menu.contains(e.relatedTarget)) return;
      menu.open = false;
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); }
    });
    document.addEventListener('click', (e) => { if (menu.open && !menu.contains(e.target)) menu.open = false; });
  }

  // ---- Trade tabs (WAI-ARIA tabs pattern; without JS all panels stay visible) ----
  const tablist = document.querySelector('.studio-tabs[role="tablist"]');
  if (tablist) {
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
    const panels = tabs.map((t) => document.getElementById(t.getAttribute('aria-controls')));
    const select = (index, focus) => {
      tabs.forEach((tab, k) => {
        const on = k === index;
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
        if (panels[k]) panels[k].hidden = !on;
      });
      if (focus) {
        tabs[index].focus();
        tabs[index].scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    };
    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => select(i, false));
      tab.addEventListener('keydown', (e) => {
        const last = tabs.length - 1;
        const next = { ArrowRight: i === last ? 0 : i + 1, ArrowLeft: i === 0 ? last : i - 1, Home: 0, End: last }[e.key];
        if (next === undefined) return;
        e.preventDefault();
        select(next, true);
      });
    });
    select(Math.max(0, tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true')), false);
  }

  // ---- Lazy, in-view autoplay for muted demo videos (localized pause/play + live reduced-motion listener) ----
  const videos = Array.from(document.querySelectorAll('video.autoplay'));
  const state = new WeakMap();

  const buttonFor = (video) => {
    const fig = video.closest('figure');
    return fig ? fig.querySelector('.vidctl') : null;
  };
  const setButton = (video) => {
    const btn = buttonFor(video);
    if (!btn) return;
    const paused = video.paused;
    const name = video.dataset.label || 'video';
    const verb = paused ? (btn.dataset.play || 'Play') : (btn.dataset.pause || 'Pause');
    btn.classList.toggle('is-paused', paused);
    btn.setAttribute('aria-label', `${verb} ${name}`);
  };
  const small = window.matchMedia('(max-width: 560px)');
  const posterFor = (video) => (small.matches && video.dataset.posterSm) || video.dataset.poster;
  const loadPoster = (video) => {
    const src = posterFor(video);
    if (src && !video.poster) video.poster = src;
  };
  small.addEventListener('change', () => {
    videos.forEach((video) => {
      if (video.poster && video.paused && video.currentTime === 0) video.poster = posterFor(video);
    });
  });

  const tryPlay = (video) => {
    if (video.preload !== 'auto') video.preload = 'auto';
    const p = video.play();
    if (p && typeof p.catch === 'function') p.catch(() => setButton(video));
  };

  const lite = window.matchMedia('(max-width: 560px)').matches || !!(navigator.connection && navigator.connection.saveData);

  videos.forEach((video) => {
    state.set(video, { userPaused: reduceMotion.matches || lite, userStarted: false, autoPause: false });
    video.controls = false;
    const btn = buttonFor(video);
    const takeOver = (fromButton) => {
      const s = state.get(video);
      video.controls = true;
      if (btn) btn.hidden = true;
      if (fromButton) video.focus();
      if (video.paused) {
        s.userPaused = false;
        s.userStarted = true;
        tryPlay(video);
      } else if (fromButton) {
        s.userPaused = true;
        s.userStarted = false;
        video.pause();
      }
    };
    video.addEventListener('click', () => { if (!video.controls) takeOver(false); });
    video.addEventListener('play', () => { state.get(video).userPaused = false; setButton(video); });
    video.addEventListener('pause', () => {
      const s = state.get(video);
      if (s.autoPause) s.autoPause = false;
      else if (!document.hidden) { s.userPaused = true; s.userStarted = false; }
      setButton(video);
    });
    setButton(video);

    if (btn) {
      btn.hidden = false;
      btn.addEventListener('click', () => takeOver(true));
    }
  });

  // React immediately if prefers-reduced-motion is toggled while page is open (EN 301 549 §9.7)
  reduceMotion.addEventListener('change', (e) => {
    if (!e.matches) return;
    videos.forEach((video) => {
      const s = state.get(video);
      if (s && !s.userStarted && !video.paused) {
        s.userPaused = true;
        video.pause();
      }
    });
  });

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const video = entry.target;
          const s = state.get(video);
          if (entry.isIntersecting && entry.intersectionRatio >= 0.35) {
            if (!s.userPaused && !reduceMotion.matches) tryPlay(video);
          } else if (!video.paused) {
            s.autoPause = true;
            video.pause();
          }
        }
      },
      { threshold: [0, 0.35, 0.6] },
    );
    videos.forEach((v) => io.observe(v));
    const near = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          loadPoster(entry.target);
          near.unobserve(entry.target);
        }
      },
      { rootMargin: '600px 0px' },
    );
    videos.forEach((v) => near.observe(v));
  } else {
    videos.forEach(loadPoster);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) videos.forEach((v) => v.paused || v.pause());
  });

  // ---- Screenshot lightbox (native <dialog>; creates <img> only when open for valid HTML) ----
  const dialog = document.querySelector('dialog.lightbox');
  if (dialog && typeof dialog.showModal === 'function') {
    const cap = dialog.querySelector('.lightbox__cap');
    const zoomBtn = dialog.querySelector('.lightbox__zoom');
    const view = dialog.querySelector('.lightbox__view');
    const closeBtn = dialog.querySelector('.lightbox__close');
    let opener = null;
    let img = null;

    const setZoom = (on) => {
      dialog.classList.toggle('is-zoomed', on);
      if (zoomBtn) zoomBtn.setAttribute('aria-pressed', String(on));
    };

    const updateFit = () => {
      if (!dialog.open || !img || !img.naturalWidth) return;
      const maxW = view.clientWidth || dialog.clientWidth;
      const maxH = window.innerHeight * 0.92 - 112;
      const fitted = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
      const smallImg = fitted >= 1 / 1.15;
      if (smallImg === dialog.classList.contains('is-small')) return;
      dialog.classList.toggle('is-small', smallImg);
      if (smallImg) {
        if (zoomBtn && document.activeElement === zoomBtn && closeBtn) closeBtn.focus();
        if (zoomBtn) zoomBtn.hidden = true;
      } else if (zoomBtn) {
        zoomBtn.hidden = false;
      }
      setZoom(false);
    };

    window.addEventListener('resize', updateFit);
    document.querySelectorAll('.studio-zoom[data-full]').forEach((btn) => {
      btn.addEventListener('click', () => {
        opener = btn;
        const thumb = btn.querySelector('img');
        dialog.classList.remove('is-small');
        if (zoomBtn) zoomBtn.hidden = false;
        setZoom(false);
        view.innerHTML = '';
        img = document.createElement('img');
        img.src = btn.dataset.full;
        img.alt = thumb ? thumb.alt : '';
        img.addEventListener('load', updateFit);
        img.addEventListener('click', () => {
          if (!dialog.classList.contains('is-small')) setZoom(!dialog.classList.contains('is-zoomed'));
        });
        view.appendChild(img);
        cap.textContent = btn.dataset.caption || '';
        dialog.showModal();
        if (img.complete) updateFit();
      });
    });

    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
    if (zoomBtn) {
      zoomBtn.addEventListener('click', () => {
        setZoom(!dialog.classList.contains('is-zoomed'));
        if (dialog.classList.contains('is-zoomed') && view) view.focus();
      });
    }
    dialog.addEventListener('close', () => {
      view.innerHTML = '';
      img = null;
      if (opener) opener.focus();
    });
  }

  // ---- Pure-DOM feature catalog filter with live WCAG 4.1.3 status announcements ----
  const filterRoot = document.querySelector('[data-feature-filter]');
  const featureGrid = document.querySelector('[data-feature-grid]');
  if (filterRoot && featureGrid) {
    const chips = Array.from(filterRoot.querySelectorAll('.filter-chip'));
    const searchInput = filterRoot.querySelector('[data-feature-search]');
    const cards = Array.from(featureGrid.querySelectorAll('[data-cat]'));
    const statusEl = document.querySelector('[data-feature-status]');
    const resetBtn = document.querySelector('[data-feature-reset]');
    let activeCat = 'all';
    let announceTimer = 0;

    const formatStatus = (count) => {
      if (!statusEl) return '';
      if (count === 0) return statusEl.dataset.msgZero || '0 results';
      if (count === 1) return statusEl.dataset.msgOne || '1 result';
      return (statusEl.dataset.msgMany || '{{count}} results').replace('{{count}}', String(count));
    };

    const applyFilter = (immediate) => {
      const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
      let shown = 0;
      cards.forEach((card) => {
        const catOk = activeCat === 'all' || card.dataset.cat === activeCat;
        const textOk = !q || (card.dataset.search || '').includes(q);
        const visible = catOk && textOk;
        card.hidden = !visible;
        if (visible) shown++;
      });
      if (resetBtn) resetBtn.hidden = !(activeCat !== 'all' || q !== '');
      if (statusEl) {
        clearTimeout(announceTimer);
        const update = () => {
          statusEl.textContent = formatStatus(shown);
          statusEl.classList.toggle('is-empty', shown === 0);
        };
        if (immediate) update();
        else announceTimer = setTimeout(update, 220);
      }
    };

    chips.forEach((chip) => {
      chip.addEventListener('click', () => {
        activeCat = chip.dataset.cat || 'all';
        chips.forEach((c) => {
          const on = c === chip;
          c.classList.toggle('is-active', on);
          c.setAttribute('aria-pressed', String(on));
        });
        applyFilter(true);
      });
    });

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        activeCat = 'all';
        if (searchInput) searchInput.value = '';
        chips.forEach((c) => {
          const on = c.dataset.cat === 'all';
          c.classList.toggle('is-active', on);
          c.setAttribute('aria-pressed', String(on));
        });
        applyFilter(true);
        if (searchInput) searchInput.focus();
      });
    }

    if (searchInput) searchInput.addEventListener('input', () => applyFilter(false));
    applyFilter(true);
  }

  // ---- Pure-DOM forum video category filter (pauses hidden videos, zero storage) ----
  const vidFilterRoot = document.querySelector('[data-video-filter]');
  const vidGrid = document.querySelector('[data-video-grid]');
  if (vidFilterRoot && vidGrid) {
    const vChips = Array.from(vidFilterRoot.querySelectorAll('.filter-chip'));
    const vCards = Array.from(vidGrid.querySelectorAll('[data-vcat]'));
    const vStatus = vidFilterRoot.querySelector('[data-video-status]');
    const setVideoCat = (cat) => {
      let shown = 0;
      vChips.forEach((c) => {
        const on = (c.dataset.vcat || 'all') === cat;
        c.classList.toggle('is-active', on);
        c.setAttribute('aria-pressed', String(on));
      });
      vCards.forEach((card) => {
        const visible = cat === 'all' || card.dataset.vcat === cat;
        card.hidden = !visible;
        if (visible) {
          shown++;
        } else {
          const v = card.querySelector('video');
          if (v && !v.paused) v.pause();
        }
      });
      if (vStatus) {
        vStatus.textContent = (vStatus.dataset.msgMany || '{{count}} videos').replace('{{count}}', String(shown));
      }
    };
    vChips.forEach((chip) => {
      chip.addEventListener('click', () => setVideoCat(chip.dataset.vcat || 'all'));
    });
    window.addEventListener('hashchange', () => {
      const target = document.getElementById(location.hash.slice(1));
      if (target && target.hidden && target.closest('[data-video-grid]')) setVideoCat('all');
    });
    setVideoCat('all');
  }

  // ---- Pure-DOM comparison matrix search & collapsible sections (zero storage) ----
  const cmpControls = document.querySelector('[data-cmp-controls]');
  const cmpTable = document.querySelector('[data-cmp-table]');
  if (cmpControls && cmpTable) {
    const searchInput = cmpControls.querySelector('[data-cmp-search]');
    const expandBtn = cmpControls.querySelector('[data-cmp-expand]');
    const collapseBtn = cmpControls.querySelector('[data-cmp-collapse]');
    const resetBtn = cmpControls.querySelector('[data-cmp-reset]');
    const statusEl = document.querySelector('[data-cmp-status]');
    const suffix = (statusEl && statusEl.dataset.rowsSuffix) || 'items';
    const totalRows = Number((statusEl && statusEl.dataset.total) || 0);
    const sections = Array.from(cmpTable.querySelectorAll('tbody[data-cmp-section]')).map((tbody) => ({
      tbody,
      toggle: tbody.querySelector('[data-cmp-toggle]'),
      countEl: tbody.querySelector('[data-cmp-sec-count]'),
      rows: Array.from(tbody.querySelectorAll('tr[data-cmp-row]')),
      open: tbody.dataset.defaultOpen === 'true',
    }));
    let announceTimer = 0;

    const renderSection = (sec, isSearching, matchCount) => {
      const openNow = isSearching ? matchCount > 0 : sec.open;
      sec.tbody.hidden = isSearching && matchCount === 0;
      if (sec.toggle) sec.toggle.setAttribute('aria-expanded', String(openNow));
      if (sec.countEl) {
        sec.countEl.textContent = isSearching
          ? `${matchCount}/${sec.rows.length} ${suffix}`
          : `${sec.rows.length} ${suffix}`;
      }
      sec.rows.forEach((row) => {
        const matched = row.dataset.matched !== 'false';
        row.hidden = !openNow || !matched;
      });
    };

    const applySearch = (immediate) => {
      const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
      const terms = q ? q.split(/\s+/) : [];
      const isSearching = terms.length > 0;
      let totalMatched = 0;
      sections.forEach((sec) => {
        let secMatched = 0;
        sec.rows.forEach((row) => {
          const hay = row.dataset.search || '';
          const ok = !isSearching || terms.every((term) => hay.includes(term));
          row.dataset.matched = String(ok);
          if (ok) secMatched++;
        });
        totalMatched += secMatched;
        renderSection(sec, isSearching, secMatched);
      });
      if (resetBtn) resetBtn.hidden = !isSearching;
      if (statusEl) {
        clearTimeout(announceTimer);
        const update = () => {
          if (!isSearching) {
            statusEl.textContent = (statusEl.dataset.msgAll || 'Showing {{count}}').replace('{{count}}', String(totalRows));
            statusEl.classList.remove('is-empty');
          } else if (totalMatched === 0) {
            statusEl.textContent = statusEl.dataset.msgZero || '0 matches';
            statusEl.classList.add('is-empty');
          } else {
            statusEl.textContent = (statusEl.dataset.msgMatch || 'Showing {{count}}').replace('{{count}}', String(totalMatched));
            statusEl.classList.remove('is-empty');
          }
        };
        if (immediate) update();
        else announceTimer = setTimeout(update, 200);
      }
    };

    sections.forEach((sec) => {
      if (!sec.toggle) return;
      sec.toggle.addEventListener('click', () => {
        const isSearching = Boolean(searchInput && searchInput.value.trim());
        const expanded = sec.toggle.getAttribute('aria-expanded') === 'true';
        const nextOpen = !expanded;
        if (!isSearching) sec.open = nextOpen;
        sec.toggle.setAttribute('aria-expanded', String(nextOpen));
        sec.rows.forEach((row) => {
          const matched = row.dataset.matched !== 'false';
          row.hidden = !nextOpen || !matched;
        });
      });
    });

    if (expandBtn) {
      expandBtn.addEventListener('click', () => {
        sections.forEach((sec) => {
          sec.open = true;
          if (!sec.tbody.hidden) {
            if (sec.toggle) sec.toggle.setAttribute('aria-expanded', 'true');
            sec.rows.forEach((row) => { row.hidden = row.dataset.matched === 'false'; });
          }
        });
      });
    }
    if (collapseBtn) {
      collapseBtn.addEventListener('click', () => {
        sections.forEach((sec) => {
          sec.open = false;
          if (!sec.tbody.hidden) {
            if (sec.toggle) sec.toggle.setAttribute('aria-expanded', 'false');
            sec.rows.forEach((row) => { row.hidden = true; });
          }
        });
      });
    }
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (searchInput) { searchInput.value = ''; searchInput.focus(); }
        applySearch(true);
      });
    }
    if (searchInput) searchInput.addEventListener('input', () => applySearch(false));
    applySearch(true);
  }

  // ---- OS-adapted Hero CTA & Recommended Download card (pure client-side, zero cookies/storage/network) ----
  const detectDesktopOs = () => {
    const uad = navigator.userAgentData && navigator.userAgentData.platform ? String(navigator.userAgentData.platform) : '';
    const plat = uad || String(navigator.platform || '');
    const ua = String(navigator.userAgent || '');
    const combined = `${plat} ${ua}`;
    if (/android|iphone|ipad|ipod|mobile/i.test(combined)) return 'mobile';
    if (/mac/i.test(plat) && navigator.maxTouchPoints > 1) return 'mobile';
    if (/win/i.test(plat) || /windows/i.test(ua)) return 'windows';
    if (/mac/i.test(plat) || /macintosh|mac os x/i.test(ua)) return 'macos';
    if (/linux|x11|cros/i.test(plat) || /linux/i.test(ua)) return 'linux';
    return 'unknown';
  };

  const detectedOs = detectDesktopOs();

  const heroOsCta = document.querySelector('[data-os-hero-cta]');
  if (heroOsCta) {
    const key = detectedOs === 'windows' ? 'win' : (detectedOs === 'macos' ? 'mac' : (detectedOs === 'linux' ? 'linux' : 'fallback'));
    const nextHref = heroOsCta.dataset[`${key}Href`];
    const nextLabel = heroOsCta.dataset[`${key}Label`];
    const nextTrack = heroOsCta.dataset[`${key}Track`];
    const nextDownload = heroOsCta.dataset[`${key}Download`] === 'true';
    const nextExternal = heroOsCta.dataset[`${key}External`] === 'true';
    const nextIcon = heroOsCta.dataset[`${key}Icon`] || 'dl';
    if (nextHref && nextLabel) {
      heroOsCta.setAttribute('href', nextHref);
      const labelEl = heroOsCta.querySelector('[data-os-cta-label]');
      if (labelEl) labelEl.textContent = nextLabel;
      if (nextTrack) heroOsCta.dataset.trackLabel = nextTrack;
      if (nextDownload) heroOsCta.setAttribute('download', '');
      else heroOsCta.removeAttribute('download');
      if (nextExternal) {
        heroOsCta.setAttribute('target', '_blank');
        heroOsCta.setAttribute('rel', 'noopener');
      } else {
        heroOsCta.removeAttribute('target');
        heroOsCta.removeAttribute('rel');
      }
      heroOsCta.querySelectorAll('[data-os-icon]').forEach((ico) => {
        ico.hidden = ico.dataset.osIcon !== nextIcon;
      });
    }
  }

  const osRec = document.querySelector('[data-os-rec]');
  if (osRec) {
    const panels = Array.from(osRec.querySelectorAll('[data-os-panel]'));
    const targetOs = (detectedOs === 'macos' || detectedOs === 'linux') ? detectedOs : 'windows';
    if (panels.some((p) => p.dataset.osPanel === targetOs)) {
      panels.forEach((p) => { p.hidden = p.dataset.osPanel !== targetOs; });
    }
  }

  // Open the collapsible "Other downloads" section when triggered from the 3-point guide
  document.querySelectorAll('[data-open-other-downloads]').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const details = document.getElementById('other-downloads');
      if (details && details.tagName === 'DETAILS') details.open = true;
    });
  });
})();
