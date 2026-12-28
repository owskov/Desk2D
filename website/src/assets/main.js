// Desk2D — desk2d.com
// Progressive enhancement only. No cookies, no storage, no network requests beyond same-origin media.
(() => {
  'use strict';

  document.documentElement.classList.add('js');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ---- Section menu (tablets/phones) and language menu (globe): close on jump, Escape, outside click, and focus
  // leaving the menu. Both are <details> and work without this script; only one is open at a time.
  const MENU_SELECTOR = '.topbar__menu, .lang-menu';
  const menus = Array.from(document.querySelectorAll(MENU_SELECTOR));
  menus.forEach((menu) => {
    menu.addEventListener('click', (e) => { if (e.target.closest('a')) menu.open = false; });
    menu.addEventListener('focusout', (e) => {
      if (!menu.open) return;
      if (e.relatedTarget && menu.contains(e.relatedTarget)) return;
      menu.open = false;
    });
    menu.addEventListener('toggle', () => {
      if (menu.open) menus.forEach((other) => { if (other !== menu) other.open = false; });
    });
  });
  if (menus.length) {
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const open = menus.find((menu) => menu.open);
      if (open) { open.open = false; open.querySelector('summary').focus(); }
    });
    document.addEventListener('click', (e) => {
      menus.forEach((menu) => { if (menu.open && !menu.contains(e.target)) menu.open = false; });
    });
  }

  // ---- Responsive topbar: rope-transpose into left margin on wide screens, sticky bar on narrower viewports + scroll-spy ----
  const topbar = document.querySelector('.topbar');
  if (topbar) {
    const inner = topbar.querySelector('.topbar__inner');
    const brand = topbar.querySelector('.brand-lockup');
    const navLinks = Array.from(topbar.querySelectorAll('.topbar__nav > a'));
    const actionLinks = Array.from(topbar.querySelectorAll('.topbar__actions > a, .topbar__actions > .lang-menu'));
    const mobileLinks = Array.from(topbar.querySelectorAll('.topbar__menu-panel > a'));
    const ropeSvg = topbar.querySelector('.topbar__rope');
    const ropePath = topbar.querySelector('.topbar__rope-path');
    const railLine = topbar.querySelector('.topbar__rail-line');
    const railDot = topbar.querySelector('.topbar__rail-dot');
    const items = [brand, ...navLinks, ...actionLinks].filter(Boolean);
    items.forEach((el) => el.classList.add('topbar__item'));

    const getScrollY = () => Math.max(0, window.scrollY || document.documentElement.scrollTop || 0);

    // Smooth scroll to top when clicking the brand logo on the same page while scrolled (unmodified primary click only)
    if (brand) {
      brand.addEventListener('click', (e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if (getScrollY() > 36 && brand.pathname === window.location.pathname) {
          e.preventDefault();
          window.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
        }
      });
    }

    // Collect in-page anchor targets for scroll-spy in DOM document order (nav links only so the rail dot stays on the vertical line)
    const anchorLinks = [...navLinks, ...mobileLinks].filter((a) => {
      const href = a.getAttribute('href') || '';
      return href.startsWith('#') && href.length > 1;
    });
    const sectionMap = new Map();
    anchorLinks.forEach((a) => {
      const id = a.getAttribute('href').slice(1);
      const sec = document.getElementById(id);
      if (!sec) return;
      if (!sectionMap.has(id)) sectionMap.set(id, { id, el: sec, links: [] });
      sectionMap.get(id).links.push(a);
    });
    const spySections = Array.from(sectionMap.values()).sort((a, b) => (
      a.el === b.el ? 0 : (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
    ));

    let canRope = false;
    let baseRects = [];
    let railTargets = [];
    let railAxisX = 14;
    let railLineY1 = 0;
    let railLineY2 = 0;
    let lastTopbarH = 68;
    let curT = 0;
    let targetT = 0;
    let lastRenderedT = -1;
    let lastRenderedActive = null;
    let rafId = 0;
    let activeSectionId = '';
    let isMeasuring = false;
    const SCROLL_SPAN = 280;
    const navLinkSet = new Set(navLinks);
    const lastNavLink = navLinks.length ? navLinks[navLinks.length - 1] : null;
    const consentBanner = document.querySelector('aside[data-track-endpoint]');

    const resetRopeTransforms = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      items.forEach((el) => {
        el.style.transform = '';
        el.classList.remove('is-rope-flying');
      });
      topbar.style.removeProperty('--topbar-bg-alpha');
      topbar.style.removeProperty('--topbar-ver-alpha');
      topbar.style.removeProperty('--rope-path-alpha');
      topbar.style.removeProperty('--rail-line-alpha');
      topbar.style.removeProperty('--rail-dot-alpha');
      topbar.style.removeProperty('--brand-dock-w');
      topbar.style.removeProperty('--brand-full-w');
      topbar.classList.remove('is-rope-docked');
      document.documentElement.classList.remove('nav-rope-docked');
    };

    const measure = () => {
      if (!inner || isMeasuring) return;
      isMeasuring = true;
      try {
        // Temporarily restore resting horizontal layout for accurate measurements
        const wasRope = topbar.classList.contains('is-rope-mode');
        const wasStuck = topbar.classList.contains('is-stuck');
        topbar.classList.remove('is-rope-mode', 'is-rope-docked', 'is-stuck');
        document.documentElement.classList.remove('nav-rope-docked');
        items.forEach((el) => {
          el.style.transform = '';
          el.classList.remove('is-rope-flying');
        });

        const vw = document.documentElement.clientWidth || window.innerWidth;
        const vh = document.documentElement.clientHeight || window.innerHeight;
        const topbarH = Math.round(topbar.getBoundingClientRect().height) || 68;
        lastTopbarH = topbarH;
        document.documentElement.style.setProperty('--topbar-h', `${topbarH}px`);
        const flowMenu = vw <= 1260 && (vh - topbarH < 180 || vh <= 460);
        topbar.classList.toggle('is-flow-menu', flowMenu);
        document.documentElement.classList.toggle('nav-flow-menu', flowMenu);

        // Read header, inner, and item rects from the same settled layout (after flowMenu position change)
        const tbRect = topbar.getBoundingClientRect();
        const innerRect = inner.getBoundingClientRect();
        const padLeft = parseFloat(getComputedStyle(inner).paddingLeft) || 24;
        const contentLeft = innerRect.left + padLeft;

        const rects = items.map((el) => {
          const r = el.getBoundingClientRect();
          return {
            el,
            x: r.left - tbRect.left,
            y: r.top - tbRect.top,
            w: r.width,
            h: r.height,
          };
        });

        // Measure effective max item width and real item heights (handles 44px touch targets & 200% text zoom)
        let maxRailW = 0;
        let brandDockW = 124;
        let brandFullW = 124;
        let brandH = 40;
        let maxNavH = 36;
        let maxActH = 36;

        rects.forEach((r) => {
          if (r.el === brand) {
            const mark = brand.querySelector('.brand-lockup__mark');
            const name = brand.querySelector('.brand-lockup__name');
            const nameRight = name ? name.getBoundingClientRect().right : (mark ? mark.getBoundingClientRect().right : r.x + 110);
            const brandLeft = brand.getBoundingClientRect().left;
            brandFullW = Math.ceil(r.w);
            brandDockW = Math.min(brandFullW, Math.ceil(Math.max(80, nameRight - brandLeft + 8)));
            brandH = Math.ceil(Math.max(40, r.h));
            if (brandDockW > maxRailW) maxRailW = brandDockW;
          } else {
            if (r.w > maxRailW) maxRailW = r.w;
            if (navLinkSet.has(r.el)) {
              if (r.h > maxNavH) maxNavH = r.h;
            } else if (r.h > maxActH) {
              maxActH = r.h;
            }
          }
        });
        maxRailW = Math.ceil(maxRailW);

        const navStep = Math.max(34, Math.ceil(maxNavH) + 2);
        const actStep = Math.max(40, Math.ceil(maxActH) + 6);
        const navGapBefore = 10;
        const actGapBefore = 14;
        const totalRailH = brandH + navGapBefore + navLinks.length * navStep + actGapBefore + actionLinks.length * actStep;

        const bannerH = (consentBanner && !consentBanner.hidden)
          ? Math.ceil(consentBanner.getBoundingClientRect().height)
          : 0;
        const availH = vh - (bannerH > 0 ? bannerH + 16 : 24);

        const fitsWidth = vw > 1260 && contentLeft >= maxRailW + 38;
        const fitsHeight = availH >= totalRailH + 36;
        canRope = !reduceMotion.matches && fitsWidth && fitsHeight && Boolean(ropeSvg);

        if (canRope) {
          baseRects = rects;
          topbar.style.setProperty('--brand-dock-w', `${brandDockW}px`);
          topbar.style.setProperty('--brand-full-w', `${brandFullW}px`);
          const idealOffset = Math.max(maxRailW + 44, 184);
          const railX = Math.max(18, Math.round(contentLeft - idealOffset));
          const railTop = Math.max(20, Math.min(72, Math.round((availH - totalRailH) * 0.22)));
          railAxisX = Math.max(8, railX - 10);

          let curY = railTop;
          let firstNavY = 0;
          let lastNavY = 0;
          railTargets = rects.map((r) => {
            const y = curY;
            if (r.el === brand) {
              curY += brandH + navGapBefore;
            } else if (navLinkSet.has(r.el)) {
              if (!firstNavY) firstNavY = y + r.h * 0.5;
              lastNavY = y + r.h * 0.5;
              curY += navStep;
              if (r.el === lastNavLink) curY += actGapBefore;
            } else {
              curY += actStep;
            }
            return { x: railX, y };
          });
          railLineY1 = firstNavY || railTop + 48;
          railLineY2 = lastNavY || railTop + 260;
          topbar.classList.add('is-rope-mode');
          if (ropeSvg) ropeSvg.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
        } else {
          baseRects = [];
          railTargets = [];
          resetRopeTransforms();
          if (wasStuck) topbar.classList.add('is-stuck');
        }

        lastRenderedT = -1;
        lastRenderedActive = null;
        if (wasRope && !canRope) curT = 0;
        targetT = Math.max(0, Math.min(1, getScrollY() / SCROLL_SPAN));
        if (canRope) {
          curT = targetT;
          renderRope(curT);
        } else {
          updateStickyState();
        }
      } finally {
        isMeasuring = false;
      }
    };

    const updateStickyState = () => {
      if (canRope || topbar.classList.contains('is-flow-menu')) {
        topbar.classList.remove('is-stuck');
        return;
      }
      const vh = document.documentElement.clientHeight || window.innerHeight;
      const stuck = getScrollY() > 24 && vh > 460;
      topbar.classList.toggle('is-stuck', stuck);
    };

    const updateScrollSpy = () => {
      if (!spySections.length) return '';
      const vh = document.documentElement.clientHeight || window.innerHeight || 800;
      const sy = getScrollY();
      const atBottom = sy + vh >= document.documentElement.scrollHeight - 24;
      let nextActive = '';
      if (atBottom) {
        nextActive = spySections[spySections.length - 1].id;
      } else if (sy > 80) {
        const threshold = canRope ? Math.min(220, vh * 0.3) : Math.max(130, lastTopbarH + 40);
        for (let i = 0; i < spySections.length; i++) {
          const top = spySections[i].el.getBoundingClientRect().top;
          if (top <= threshold) nextActive = spySections[i].id;
        }
      }
      if (nextActive !== activeSectionId) {
        activeSectionId = nextActive;
        spySections.forEach((s) => {
          const on = s.id === activeSectionId;
          s.links.forEach((a) => {
            if (on) a.setAttribute('aria-current', 'location');
            else if (a.getAttribute('aria-current') === 'location') a.removeAttribute('aria-current');
          });
        });
      }
      return activeSectionId;
    };

    const renderRope = (t) => {
      if (!canRope || !baseRects.length) return;
      const clamped = Math.max(0, Math.min(1, t));
      lastRenderedT = clamped;
      lastRenderedActive = activeSectionId;
      const bgAlpha = Math.max(0, 1 - clamped * 1.55);
      const verAlpha = Math.max(0, 1 - clamped * 2.2);
      const docked = clamped > 0.55;

      topbar.style.setProperty('--topbar-bg-alpha', bgAlpha.toFixed(3));
      topbar.style.setProperty('--topbar-ver-alpha', verAlpha.toFixed(3));
      topbar.classList.toggle('is-rope-docked', docked);
      document.documentElement.classList.toggle('nav-rope-docked', docked);

      const n = baseRects.length;
      const pts = [];
      let activeDotY = null;

      for (let i = 0; i < n; i++) {
        const s = baseRects[i];
        const e = railTargets[i];
        const delay = i * (0.36 / Math.max(1, n - 1));
        const span = 0.64;
        const local = Math.max(0, Math.min(1, (clamped - delay) / span));
        const p = local <= 0 ? 0 : (local >= 1 ? 1 : 1 - Math.pow(1 - local, 3));
        const sag = Math.sin(p * Math.PI);

        // Quadratic Bezier draping curve from topbar down into left margin
        const ctrlX = s.x * 0.2 + e.x * 0.8 - 18 * sag;
        const ctrlY = Math.max(s.y, e.y) + 42 * (1 + i * 0.085);
        const inv = 1 - p;
        const cx = inv * inv * s.x + 2 * inv * p * ctrlX + p * p * e.x;
        const cy = inv * inv * s.y + 2 * inv * p * ctrlY + p * p * e.y;
        const dx = cx - s.x;
        const dy = cy - s.y;
        const tilt = -5.5 * sag * (i === 0 ? 0.35 : 1);

        if (local <= 0.001) {
          s.el.style.transform = '';
          s.el.classList.remove('is-rope-flying');
        } else {
          s.el.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) rotate(${tilt.toFixed(2)}deg)`;
          s.el.classList.toggle('is-rope-flying', local > 0.04 && local < 0.92);
        }

        pts.push({ x: cx + 6, y: cy + s.h * 0.5 });
        if (navLinkSet.has(s.el)) {
          if (activeSectionId && s.el.getAttribute('href') === `#${activeSectionId}`) {
            activeDotY = cy + s.h * 0.5;
          } else if (!activeSectionId && s.el.getAttribute('aria-current') === 'page') {
            activeDotY = cy + s.h * 0.5;
          }
        }
      }

      if (ropePath && railLine && railDot) {
        const motionAlpha = Math.sin(clamped * Math.PI) * 0.42;
        if (clamped > 0.015 && clamped < 0.985 && pts.length > 1) {
          let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
          for (let i = 1; i < pts.length; i++) {
            const prev = pts[i - 1];
            const curr = pts[i];
            const mx = ((prev.x + curr.x) * 0.5).toFixed(1);
            const my = ((prev.y + curr.y) * 0.5).toFixed(1);
            d += ` Q ${prev.x.toFixed(1)} ${prev.y.toFixed(1)}, ${mx} ${my}`;
          }
          const last = pts[pts.length - 1];
          d += ` T ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
          ropePath.setAttribute('d', d);
          topbar.style.setProperty('--rope-path-alpha', motionAlpha.toFixed(3));
        } else {
          topbar.style.setProperty('--rope-path-alpha', '0');
        }

        const railAlpha = Math.max(0, (clamped - 0.6) / 0.4);
        railLine.setAttribute('x1', String(railAxisX));
        railLine.setAttribute('x2', String(railAxisX));
        railLine.setAttribute('y1', String(Math.round(railLineY1)));
        railLine.setAttribute('y2', String(Math.round(railLineY2)));
        topbar.style.setProperty('--rail-line-alpha', (railAlpha * 0.9).toFixed(3));

        if (railAlpha > 0.05 && activeDotY !== null) {
          railDot.setAttribute('cx', String(railAxisX));
          railDot.setAttribute('cy', activeDotY.toFixed(1));
          topbar.style.setProperty('--rail-dot-alpha', railAlpha.toFixed(3));
        } else {
          topbar.style.setProperty('--rail-dot-alpha', '0');
        }
      }
    };

    const tick = () => {
      rafId = 0;
      updateScrollSpy();
      if (!canRope) {
        updateStickyState();
        return;
      }
      const diff = targetT - curT;
      if (Math.abs(diff) < 0.0015) {
        curT = targetT;
        if (curT !== lastRenderedT || activeSectionId !== lastRenderedActive) {
          renderRope(curT);
        }
        return;
      }
      curT += diff * 0.22;
      renderRope(curT);
      rafId = requestAnimationFrame(tick);
    };

    const scheduleTick = () => {
      targetT = Math.max(0, Math.min(1, getScrollY() / SCROLL_SPAN));
      if (!rafId) rafId = requestAnimationFrame(tick);
    };

    let resizeTimer = 0;
    const onResize = () => {
      if (isMeasuring) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        measure();
        updateScrollSpy();
        if (canRope) renderRope(curT);
      }, 90);
    };

    // WCAG 2.2 §2.4.11 (Focus Not Obscured): ensure keyboard focus never lands behind the sticky topbar (notably WebKit/Safari Shift+Tab)
    let keyboardFocus = false;
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' || e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') keyboardFocus = true;
    }, true);
    document.addEventListener('pointerdown', () => { keyboardFocus = false; }, true);
    document.addEventListener('focusin', (e) => {
      if (!keyboardFocus || canRope || !topbar || topbar.contains(e.target)) return;
      const target = e.target;
      if (!(target instanceof Element) || target.closest('dialog')) return;
      requestAnimationFrame(() => {
        if (canRope || document.activeElement !== target) return;
        if (getComputedStyle(topbar).position !== 'sticky') return;
        const tbRect = topbar.getBoundingClientRect();
        if (tbRect.height <= 0 || tbRect.bottom <= 0) return;
        const r = target.getBoundingClientRect();
        const minTop = tbRect.bottom + 12;
        if (r.height > 0 && r.top < minTop) {
          const delta = Math.round(r.top - minTop);
          try { window.scrollBy({ top: delta, behavior: 'instant' }); } catch { window.scrollBy(0, delta); }
        }
      });
    });

    window.addEventListener('scroll', scheduleTick, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onResize, { passive: true });
    }
    if ('ResizeObserver' in window && inner) {
      let lastInnerW = Math.round(inner.getBoundingClientRect().width);
      let lastFont = getComputedStyle(document.documentElement).fontSize;
      let lastLine = getComputedStyle(inner).lineHeight;
      const ro = new ResizeObserver(() => {
        if (isMeasuring) return;
        const w = Math.round(inner.getBoundingClientRect().width);
        const font = getComputedStyle(document.documentElement).fontSize;
        const line = getComputedStyle(inner).lineHeight;
        if (w !== lastInnerW || font !== lastFont || line !== lastLine) {
          lastInnerW = w;
          lastFont = font;
          lastLine = line;
          onResize();
        }
      });
      ro.observe(inner);
    }
    if ('MutationObserver' in window && consentBanner) {
      const mo = new MutationObserver(onResize);
      mo.observe(consentBanner, { attributes: true, attributeFilter: ['hidden'] });
    }
    reduceMotion.addEventListener('change', measure);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        measure();
        updateScrollSpy();
        if (canRope) renderRope(curT);
      });
    }
    measure();
    updateScrollSpy();
    if (canRope) renderRope(curT);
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

  // ---- Pure-DOM catalog filters (features & YouTube video guides) with live WCAG 4.1.3 status announcements ----
  const initCatalogFilter = ({ rootSel, gridSel, searchSel, statusSel, resetSel }) => {
    const filterRoot = document.querySelector(rootSel);
    const grid = document.querySelector(gridSel);
    if (!filterRoot || !grid) return;
    const chips = Array.from(filterRoot.querySelectorAll('.filter-chip'));
    const searchInput = filterRoot.querySelector(searchSel);
    const cards = Array.from(grid.querySelectorAll('[data-cat]'));
    const statusEl = document.querySelector(statusSel);
    const resetBtn = document.querySelector(resetSel);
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
      const terms = q ? q.split(/\s+/).filter(Boolean) : [];
      let shown = 0;
      cards.forEach((card) => {
        const catOk = activeCat === 'all' || card.dataset.cat === activeCat;
        const hay = card.dataset.search || '';
        const textOk = terms.length === 0 || terms.every((term) => hay.includes(term));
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
      if (typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
        window.dispatchEvent(new Event('desk2d:layout-change'));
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
  };

  initCatalogFilter({
    rootSel: '[data-feature-filter]',
    gridSel: '[data-feature-grid]',
    searchSel: '[data-feature-search]',
    statusSel: '[data-feature-status]',
    resetSel: '[data-feature-reset]',
  });
  initCatalogFilter({
    rootSel: '[data-yt-filter]',
    gridSel: '[data-yt-grid]',
    searchSel: '[data-yt-search]',
    statusSel: '[data-yt-status]',
    resetSel: '[data-yt-reset]',
  });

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
      if (typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
        window.dispatchEvent(new Event('desk2d:layout-change'));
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
    if (/windows (?:phone|nt [0-6]\.)|win32.+i[3-6]86/i.test(combined)) return 'unknown';
    if (/^win/i.test(plat) || /windows/i.test(ua)) return 'windows';
    if (/mac/i.test(plat) || /macintosh|mac os x/i.test(ua)) return 'macos';
    if (/cros|armv|aarch64/i.test(combined)) return 'unknown';
    if (/linux/i.test(plat) || /linux/i.test(ua)) return 'linux';
    return 'unknown';
  };

  // The download warning is a possibility, never a diagnosis of browser settings.
  const agent = navigator.userAgent || '';
  const notice = /\bEdg\//.test(agent) ? 'edge' : /\bChrome\//.test(agent) ? 'chrome' : null;
  if (notice) document.querySelectorAll('.install-notice').forEach(el => {
    el.textContent = el.dataset[notice];
  });

  const detectedOs = detectDesktopOs();
  const selectPlatform = (detectedOs) => {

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
      const targetOs = ['macos', 'linux', 'windows'].includes(detectedOs) ? detectedOs : 'browser';
      if (panels.some((p) => p.dataset.osPanel === targetOs)) {
        panels.forEach((p) => { p.hidden = p.dataset.osPanel !== targetOs; });
      }
    }

  };
  selectPlatform(detectedOs);
  // Only rule out incompatible native packages on a positive signal. No
  // persisted fingerprint, requests to a server, or assumptions about RDS.
  if (['linux', 'windows'].includes(detectedOs) && navigator.userAgentData?.getHighEntropyValues) {
    navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'wow64'])
      .then(({ architecture, bitness, wow64 }) => {
        if ((architecture && architecture !== 'x86') || (bitness === '32' && !wow64)) selectPlatform('browser');
      }).catch(() => { /* Keep the basic platform choice if hints are withheld. */ });
  }

  // Open the collapsible "Other downloads" section when triggered from the 3-point guide
  document.querySelectorAll('[data-open-other-downloads]').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const details = document.getElementById('other-downloads');
      if (details && details.tagName === 'DETAILS') details.open = true;
    });
  });

  // The protocol has no success callback. A quiet prompt is a question,
  // never a diagnosis. Never auto-start a download or interrupt a handoff.
  const help = document.querySelector('[data-store-fallback]');
  const store = document.querySelector('[data-store-cta][href^="ms-windows-store:"]');
  if (help) {
    let timer;
    const cancel = () => window.clearTimeout(timer);
    const title = help.querySelector('[data-install-title]');
    const original = title.textContent;
    store?.addEventListener('click', () => {
      cancel();
      if (help.open) return;
      timer = window.setTimeout(() => {
        if (!document.hidden && document.hasFocus() && !help.open) {
          title.textContent = title.dataset.question;
          help.open = true;
        }
      }, 2500);
    });
    document.addEventListener('visibilitychange', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('pagehide', cancel);
    document.addEventListener('click', (e) => {
      if (!store?.contains(e.target)) cancel();
    });
    help.addEventListener('toggle', () => {
      cancel();
      if (!help.open) title.textContent = original;
    });
    help.querySelector('[data-store-fallback-close]').addEventListener('click', () => {
      help.open = false;
      help.querySelector('summary').focus();
    });
  }

  // ---- Smooth subpage bottom continuation back to next homepage section ----
  const continueBand = document.querySelector('[data-continue-home]');
  if (continueBand) {
    const targetHref = continueBand.getAttribute('href');
    const WHEEL_THRESHOLD = 720;
    const SETTLE_MS = 450;
    const DECAY_MS = 750;
    const COOLDOWN_MS = 600;
    let overscroll = 0;
    let decayTimer = 0;
    let armTimer = 0;
    let navTimer = 0;
    let navigating = false;
    let bottomArmed = false;
    let cooldownUntil = Date.now() + COOLDOWN_MS;
    let touchStartY = null;

    let edgeProgress = null;
    if (document.body && typeof document.createElement === 'function') {
      edgeProgress = document.createElement('div');
      edgeProgress.className = 'continue-edge-progress';
      edgeProgress.setAttribute('aria-hidden', 'true');
      const edgeFill = document.createElement('span');
      edgeProgress.appendChild(edgeFill);
      document.body.appendChild(edgeProgress);
    }

    const setProgress = (ratio) => {
      const clamped = Math.max(0, Math.min(1, ratio));
      const val = clamped.toFixed(3);
      const pulling = clamped > 0.02;
      continueBand.style.setProperty('--continue-p', val);
      continueBand.classList.toggle('is-pulling', pulling);
      if (edgeProgress) {
        edgeProgress.style.setProperty('--continue-p', val);
        edgeProgress.classList.toggle('is-pulling', pulling);
      }
    };

    const getScrollMetrics = () => {
      const sy = window.scrollY || document.documentElement.scrollTop || 0;
      const vh = window.innerHeight || document.documentElement.clientHeight || 0;
      const sh = document.documentElement.scrollHeight || 0;
      return { sy, vh, sh, maxScroll: Math.max(0, sh - vh) };
    };

    const atBottom = () => {
      const { sy, vh, sh, maxScroll } = getScrollMetrics();
      return maxScroll > 40 && sy + vh >= sh - 8;
    };

    const isBandVisible = () => {
      if (typeof continueBand.getBoundingClientRect !== 'function') return true;
      const r = continueBand.getBoundingClientRect();
      if (!r || r.height <= 0) return false;
      const { vh } = getScrollMetrics();
      const visiblePx = Math.min(r.bottom, vh) - Math.max(r.top, 0);
      return visiblePx >= Math.min(r.height * 0.6, vh * 0.5);
    };

    const canOverscrollAtBottom = () => {
      const { sy, vh, sh, maxScroll } = getScrollMetrics();
      if (reduceMotion.matches || maxScroll <= 40) return false;
      if (typeof continueBand.getBoundingClientRect === 'function') {
        const r = continueBand.getBoundingClientRect();
        if (!r || r.height <= 0) return false;
        const bandTopAtBottom = (sy + r.top) - maxScroll;
        const bandBottomAtBottom = bandTopAtBottom + r.height;
        const visibleAtBottom = Math.min(bandBottomAtBottom, vh) - Math.max(bandTopAtBottom, 0);
        if (visibleAtBottom < Math.min(r.height * 0.6, vh * 0.5)) return false;
      }
      return true;
    };

    const isBlocked = () => {
      if (navigating || reduceMotion.matches) return true;
      if (document.querySelector('dialog[open]')) return true;
      if (document.querySelector('.topbar__menu[open], .lang-menu[open]')) return true;
      return false;
    };

    const isControlOrScrollable = (target, deltaY, rejectInteractive) => {
      let el = target && target.nodeType === 1 ? target : (target && target.parentElement ? target.parentElement : null);
      while (el && el !== document.body && el !== document.documentElement) {
        const tag = el.tagName;
        if (tag === 'DIALOG' && el.hasAttribute && el.hasAttribute('open')) return true;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return true;
        if (rejectInteractive && (tag === 'A' || tag === 'BUTTON' || tag === 'SUMMARY')) {
          if (!continueBand.contains(el)) return true;
        }
        if (typeof el.scrollHeight === 'number' && typeof el.clientHeight === 'number' && el.scrollHeight > el.clientHeight + 2) {
          const oy = typeof getComputedStyle === 'function' ? getComputedStyle(el).overflowY : '';
          if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
            if (deltaY > 0 && (el.scrollTop || 0) + el.clientHeight < el.scrollHeight - 2) return true;
            if (deltaY < 0 && (el.scrollTop || 0) > 2) return true;
            if (typeof el.closest === 'function' && el.closest('dialog, .topbar__menu-panel, .lang-menu__panel, .cmp-wrap')) return true;
          }
        }
        el = el.parentElement;
      }
      return false;
    };

    const normalizeWheelDelta = (e) => {
      const dy = Number(e.deltaY) || 0;
      if (e.deltaMode === 1) return dy * 32;
      if (e.deltaMode === 2) return dy * (window.innerHeight || document.documentElement.clientHeight || 800);
      return dy;
    };

    const resetOverscroll = () => {
      clearTimeout(decayTimer);
      decayTimer = 0;
      overscroll = 0;
      setProgress(0);
    };

    const scheduleArm = () => {
      clearTimeout(armTimer);
      armTimer = 0;
      bottomArmed = false;
      if (!atBottom() || !isBandVisible() || isBlocked()) return;
      const wait = Math.max(SETTLE_MS, cooldownUntil - Date.now());
      armTimer = setTimeout(() => {
        armTimer = 0;
        if (atBottom() && isBandVisible() && !isBlocked() && Date.now() >= cooldownUntil) {
          bottomArmed = true;
        }
      }, wait);
    };

    const syncContinueReady = () => {
      const ready = canOverscrollAtBottom();
      if (ready) {
        continueBand.setAttribute('data-continue-scroll', 'ready');
        if (atBottom() && isBandVisible() && !bottomArmed && !armTimer) scheduleArm();
      } else {
        continueBand.removeAttribute('data-continue-scroll');
        clearTimeout(armTimer);
        armTimer = 0;
        bottomArmed = false;
        resetOverscroll();
      }
    };

    const navigateSmooth = () => {
      if (navigating || !targetHref) return;
      navigating = true;
      clearTimeout(decayTimer);
      clearTimeout(armTimer);
      decayTimer = 0;
      armTimer = 0;
      setProgress(1);
      const supportsCrossDocVT = 'CSSViewTransitionRule' in window;
      if (reduceMotion.matches || supportsCrossDocVT) {
        window.location.assign(targetHref);
        return;
      }
      document.documentElement.classList.add('is-page-transitioning');
      clearTimeout(navTimer);
      navTimer = setTimeout(() => {
        navTimer = 0;
        if (!navigating) return;
        window.location.assign(targetHref);
      }, 160);
    };

    const cancelPendingNav = () => {
      clearTimeout(navTimer);
      clearTimeout(decayTimer);
      clearTimeout(armTimer);
      navTimer = 0;
      decayTimer = 0;
      armTimer = 0;
      navigating = false;
      bottomArmed = false;
      overscroll = 0;
      touchStartY = null;
      setProgress(0);
      document.documentElement.classList.remove('is-page-transitioning');
    };

    window.addEventListener('pagehide', cancelPendingNav);
    window.addEventListener('pageshow', () => {
      cancelPendingNav();
      cooldownUntil = Date.now() + COOLDOWN_MS;
      syncContinueReady();
    });

    window.addEventListener('scroll', () => {
      if (navigating) return;
      if (atBottom() && isBandVisible()) {
        if (!bottomArmed) scheduleArm();
      } else {
        clearTimeout(armTimer);
        armTimer = 0;
        bottomArmed = false;
        if (overscroll > 0) resetOverscroll();
      }
    }, { passive: true });

    window.addEventListener('resize', syncContinueReady, { passive: true });
    window.addEventListener('load', syncContinueReady);
    window.addEventListener('desk2d:layout-change', syncContinueReady);
    if (typeof reduceMotion.addEventListener === 'function') {
      reduceMotion.addEventListener('change', syncContinueReady);
    }
    syncContinueReady();

    continueBand.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (reduceMotion.matches) return;
      e.preventDefault();
      navigateSmooth();
    });

    const scheduleDecay = () => {
      clearTimeout(decayTimer);
      decayTimer = setTimeout(() => {
        decayTimer = 0;
        if (navigating) return;
        overscroll = 0;
        setProgress(0);
      }, DECAY_MS);
    };

    window.addEventListener('wheel', (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isBlocked()) {
        bottomArmed = false;
        if (!navigating && overscroll > 0) resetOverscroll();
        return;
      }
      const dy = normalizeWheelDelta(e);
      if (isControlOrScrollable(e.target, dy, false)) return;
      if (dy <= 0) {
        if (overscroll > 0) resetOverscroll();
        return;
      }
      if (!atBottom() || !isBandVisible()) {
        bottomArmed = false;
        if (overscroll > 0) resetOverscroll();
        return;
      }
      if (!bottomArmed || Date.now() < cooldownUntil) {
        // Still settling from the scroll that reached the bottom — wait for an intentional pause
        scheduleArm();
        return;
      }
      overscroll += Math.min(140, dy);
      setProgress(overscroll / WHEEL_THRESHOLD);
      if (overscroll >= WHEEL_THRESHOLD) {
        clearTimeout(decayTimer);
        decayTimer = 0;
        navigateSmooth();
      } else {
        scheduleDecay();
      }
    }, { passive: true });

    window.addEventListener('touchstart', (e) => {
      if (e.defaultPrevented || isBlocked() || !e.touches || e.touches.length !== 1) {
        touchStartY = null;
        return;
      }
      if (!atBottom() || !isBandVisible() || !bottomArmed || Date.now() < cooldownUntil) {
        touchStartY = null;
        return;
      }
      if (isControlOrScrollable(e.target, 1, true)) {
        touchStartY = null;
        return;
      }
      touchStartY = e.touches[0].clientY;
    }, { passive: true });

    window.addEventListener('touchmove', (e) => {
      if (touchStartY === null) return;
      if (e.defaultPrevented || isBlocked() || !e.touches || e.touches.length !== 1) {
        touchStartY = null;
        if (!navigating) resetOverscroll();
        return;
      }
      const { vh } = getScrollMetrics();
      const touchThreshold = Math.min(280, Math.max(180, Math.round((vh || 700) * 0.32)));
      const pull = touchStartY - e.touches[0].clientY;
      if (pull > 12 && atBottom() && isBandVisible()) {
        setProgress(pull / touchThreshold);
        if (pull >= touchThreshold) {
          touchStartY = null;
          navigateSmooth();
        }
      } else {
        setProgress(0);
      }
    }, { passive: true });

    const endTouch = () => {
      touchStartY = null;
      if (!navigating) resetOverscroll();
    };
    window.addEventListener('touchend', endTouch, { passive: true });
    window.addEventListener('touchcancel', endTouch, { passive: true });
  }
})();

// ---- Phone visitors (renderPhonePath): send this page's address to yourself with the phone's own share
// sheet, or copy it. Copy always works: Clipboard API, then a selected text field, then the visible link to
// press and hold. No outside service, no storage and no tracking.
(() => {
  'use strict';
  const box = document.querySelector('[data-phone-path]');
  if (!box) return;
  const shareBtn = box.querySelector('[data-phone-share]');
  const copyBtn = box.querySelector('[data-phone-copy]');
  const status = box.querySelector('[data-phone-status]');
  const link = box.querySelector('[data-phone-link]');
  if (!copyBtn || !status || !link) return;
  const url = link.href;

  const say = (text) => {
    // Clear first so the same message is announced again on a second press.
    status.textContent = '';
    window.setTimeout(() => { status.textContent = text; }, 50);
  };

  const copyWithField = () => {
    const field = document.createElement('textarea');
    field.value = url;
    field.setAttribute('readonly', '');
    field.className = 'sr-only';
    document.body.appendChild(field);
    field.select();
    field.setSelectionRange(0, url.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    field.remove();
    return ok;
  };

  const copy = async () => {
    let ok = false;
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(url); ok = true; } catch { ok = false; }
    }
    if (!ok) ok = copyWithField();
    say(ok ? copyBtn.dataset.msgCopied : copyBtn.dataset.msgFailed);
    if (!ok) link.focus();
  };

  copyBtn.addEventListener('click', copy);

  if (shareBtn && typeof navigator.share === 'function') {
    shareBtn.hidden = false;
    copyBtn.classList.replace('btn--primary', 'btn--quiet');
    shareBtn.addEventListener('click', async () => {
      try {
        await navigator.share({ title: document.title, url });
      } catch (err) {
        // The visitor closed the share sheet: nothing to do. Any other failure falls back to copying.
        if (err && err.name === 'AbortError') return;
        await copy();
      }
    });
  }
})();
