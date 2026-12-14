import gsap from 'gsap';
import { BIOMES, EXITS } from '../biomes/biomes.js';
import { createStarlinkGlobe } from './starlinkGlobe.js';

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem < 10 ? '0' : ''}${rem}`;
}

const APP_ORDER = ['home', 'map', 'projects', 'contact'];

/**
 * Apple CarPlay / Tesla Cybercab Infotainment Display Controller:
 * - Left pane: Tesla EV Speedometer Cluster + Draggable SpaceX/Starlink 3D Globe
 * - Right pane:
 *     - Silky GSAP spring/blur/slide transitions between Home, Exits, and Apple-grade Contacts sheet
 *     - Spotify / CarPlay Now Playing widget with Nano Banana 3 album art
 * - Bottom Dock: 98° AC climate badge, handcrafted Nano Banana 3 app icons, mood switcher pills
 */
export function createScreenController({ audio, onFocusModeChange, onSelectExit }) {
  const screenEl = document.getElementById('cybercab-screen');
  const mapCanvas = document.getElementById('route-map');
  const panelHost = document.getElementById('panel-host');

  const playBtn = document.getElementById('audio-play-btn');
  const prevBtn = document.getElementById('audio-prev-btn');
  const nextBtn = document.getElementById('audio-next-btn');
  const scrubTrack = document.getElementById('audio-scrub');
  const scrubFill = document.getElementById('audio-scrub-fill');
  const timeCurEl = document.getElementById('audio-time-cur');
  const timeDurEl = document.getElementById('audio-time-dur');
  const eqBarsEl = document.getElementById('eq-bars');

  const speedEl = document.getElementById('hud-speed');
  const speedMobileEl = document.getElementById('hud-speed-mobile');
  const powerAccelEl = document.getElementById('ev-power-accel');
  const powerRegenEl = document.getElementById('ev-power-regen');
  const batteryBtn = document.getElementById('ev-battery-btn');
  const batteryValEl = document.getElementById('ev-battery-val');
  const clockEl = document.getElementById('hud-clock');
  const toastEl = document.getElementById('screen-toast');
  const cruiseHintEl = document.getElementById('cruise-hint');

  const dockButtons = Array.from(document.querySelectorAll('[data-dock]'));
  const vibeButtons = Array.from(document.querySelectorAll('[data-vibe]'));

  let activeApp = 'home'; // 'home' | 'map' | 'projects' | 'contact'
  let activeExitIndex = 0;
  let isFocused = false;
  let isMobileSplit = false;
  let showMiles = false;
  let toastTimer = 0;
  let activeTransition = null;

  function setFocus(val) {
    if (isFocused === val) return;
    isFocused = val;
    onFocusModeChange?.(isFocused);
    if (cruiseHintEl) {
      cruiseHintEl.textContent = isFocused
        ? 'click outside or esc to sit back'
        : 'scroll to accelerate · tap screen to interact';
    }
  }

  // Interact with ANYTHING on the 21-inch display -> smoothly zoom in!
  screenEl.addEventListener(
    'pointerdown',
    () => {
      if (!isMobileSplit && !isFocused) {
        setFocus(true);
      }
    },
    true
  );

  const globe = createStarlinkGlobe(mapCanvas, {
    onTap() {
      if (!isMobileSplit && !isFocused) {
        audio.playTap(720);
        setFocus(true);
      }
    },
  });

  batteryBtn?.addEventListener('click', () => {
    showMiles = !showMiles;
    audio.playTap(680);
    if (batteryValEl) batteryValEl.textContent = showMiles ? '294 mi' : '88%';
  });

  window.addEventListener('pointerdown', (e) => {
    if (!isFocused) return;
    if (!e.target.closest?.('#cybercab-screen')) {
      setFocus(false);
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isFocused) {
      setFocus(false);
    }
  });

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('visible'), 2200);
  }

  function updateDock() {
    dockButtons.forEach((btn) => {
      const target = btn.dataset.dock;
      const active = target === activeApp;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function buildPanelMarkup(app) {
    if (app === 'home') {
      return `
        <div class="dest-card panel-view" id="dest-swipe-card">
          <!-- Frosted Multi-Page Indicator Pill (Top Center — signals swipeable destination deck) -->
          <div class="dest-page-pill" role="tablist" aria-label="Destinations">
            ${EXITS.map(
              (ex, idx) => `
                <button
                  class="dest-page-dot ${idx === activeExitIndex ? 'active' : ''}"
                  type="button"
                  role="tab"
                  aria-selected="${idx === activeExitIndex}"
                  aria-label="Route to ${ex.name}"
                  data-exit-idx="${idx}"
                ></button>
              `
            ).join('')}
          </div>

          <!-- Horizontal Swipeable Track of Full-Bleed Destination Slides -->
          <div class="dest-track" id="dest-track" style="transform: translate3d(${-activeExitIndex * 100}%, 0, 0);">
            ${EXITS.map(
              (ex, idx) => `
                <div class="dest-slide ${idx === activeExitIndex ? 'is-active' : ''}" data-slide-idx="${idx}">
                  <div class="dest-bg-wrap" aria-hidden="true">
                    <img class="dest-bg-img" src="${ex.image}" alt="" draggable="false">
                    <div class="dest-bg-scrim"></div>
                    <div class="dest-route-scan"></div>
                  </div>

                  <div class="dest-slide-top">
                    <span class="dest-status-chip">
                      <span class="dest-live-dot" aria-hidden="true"></span>
                      ${ex.distanceMi}
                    </span>
                  </div>

                  <div class="dest-main stagger-item">
                    <div class="dest-turn-row">
                      <span class="dest-turn-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M9 19V9a4 4 0 0 1 4-4h6"/>
                          <polyline points="15 1 19 5 15 9"/>
                        </svg>
                      </span>
                      <span class="dest-code-tag">${ex.code} · ${ex.badge}</span>
                    </div>
                    <h2 class="dest-title">${ex.name}</h2>
                    <p class="dest-sub">${ex.subtitle}</p>
                  </div>

                  <div class="dest-footer stagger-item">
                    <span class="dest-eta-val">${ex.etaText}</span>
                    <a class="btn-fsd" href="${ex.url}" target="_blank" rel="noopener noreferrer">
                      <span>${ex.cta}</span>
                      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M4.5 11.5L11.5 4.5M5.5 4.5h6v6"/>
                      </svg>
                    </a>
                  </div>
                </div>
              `
            ).join('')}
          </div>
        </div>
      `;
    }

    if (app === 'projects') {
      return `
        <div class="places-view panel-view">
          <div class="places-grid">
            ${EXITS.map(
              (ex, idx) => `
              <div class="place-tile stagger-item ${idx === activeExitIndex ? 'is-routed' : ''}">
                <img class="place-tile-bg" src="${ex.image}" alt="" aria-hidden="true">
                <div class="place-tile-scrim" aria-hidden="true"></div>
                <div class="place-tile-top">
                  <span class="place-shield">${ex.shortNum}</span>
                  <span class="place-dist">${ex.distanceMi}</span>
                </div>
                <div class="place-tile-body">
                  <h4>${ex.name}</h4>
                  <p>${ex.subtitle}</p>
                </div>
                <div class="place-tile-actions">
                  <button class="place-route-btn" type="button" data-route-idx="${idx}">
                    ${idx === activeExitIndex ? 'Routed' : 'Route'}
                  </button>
                  <a class="place-go-btn" href="${ex.url}" target="_blank" rel="noopener noreferrer">
                    ${ex.cta} ↗
                  </a>
                </div>
              </div>
            `
            ).join('')}
          </div>

          <div class="place-soon-bar stagger-item">
            <span class="place-soon-dot" aria-hidden="true"></span>
            <span class="place-soon-code">EXIT 03</span>
            <span class="place-soon-text">Paving ahead — next world drops here</span>
          </div>
        </div>
      `;
    }

    // Handcrafted Zero-Redundancy Contact View: Mini Social Post Card + Clean Mail Bar
    return `
      <div class="contact-stack panel-view">
        <a class="social-post-card stagger-item" href="https://x.com/nepaliknight" target="_blank" rel="noopener noreferrer" aria-label="Open @nepaliknight profile">
          <div class="social-post-head">
            <div class="contact-avatar" aria-hidden="true"><span>NK</span></div>
            <div class="social-author">
              <div class="social-name-row">
                <span class="social-name">Nitin Karki</span>
                <svg class="social-verified" viewBox="0 0 20 20" width="13" height="13" fill="currentColor" aria-hidden="true">
                  <path d="M10 1.8l2.1 1.6 2.6-.2.9 2.5 2.2 1.4-.6 2.5.6 2.5-2.2 1.4-.9 2.5-2.6-.2L10 18.2l-2.1-1.6-2.6.2-.9-2.5-2.2-1.4.6-2.5-.6-2.5 2.2-1.4.9-2.5 2.6.2L10 1.8zm-1.1 10.6l4.4-4.4-1.1-1.1-3.3 3.3-1.6-1.6-1.1 1.1 2.7 2.7z"/>
                </svg>
              </div>
              <span class="social-handle">@nepaliknight</span>
            </div>
            <svg class="social-glyph" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
              <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
            </svg>
          </div>

          <p class="social-post-body">
            Cruising on autopilot with no wheel, building 3D worlds in the browser, and waiting on that San Diego sunset.
          </p>

          <div class="social-post-foot" aria-hidden="true">
            <span class="social-stat">
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
              14
            </span>
            <span class="social-stat">
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>
              28
            </span>
            <span class="social-stat">
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
              412
            </span>
            <span class="social-time">Just now</span>
          </div>
        </a>

        <div class="mail-bar stagger-item">
          <a class="mail-bar-link" href="mailto:nitinkarki.22@gmail.com">
            <span class="mail-icon-wrap" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="5" width="18" height="14" rx="2.5"/>
                <path d="M3.5 7l8.5 6 8.5-6"/>
              </svg>
            </span>
            <span class="mail-address">nitinkarki.22@gmail.com</span>
          </a>
          <button class="mail-copy-icon" id="btn-copy-email" type="button" title="Copy address" aria-label="Copy email address">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="9" y="9" width="11" height="11" rx="2"/>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg>
          </button>
        </div>
      </div>
    `;
  }

  let slideTween = null;

  function goToDestinationSlide(nextIdx, { notifyScene = true, playSound = true, animate = true } = {}) {
    const clamped = Math.max(0, Math.min(EXITS.length - 1, nextIdx));
    const changed = clamped !== activeExitIndex;
    activeExitIndex = clamped;

    const track = document.getElementById('dest-track');
    const dots = panelHost.querySelectorAll('.dest-page-dot');
    const slides = panelHost.querySelectorAll('.dest-slide');

    dots.forEach((dot, i) => {
      const active = i === activeExitIndex;
      dot.classList.toggle('active', active);
      dot.setAttribute('aria-selected', String(active));
    });

    slides.forEach((slide, i) => {
      slide.classList.toggle('is-active', i === activeExitIndex);
    });

    if (track) {
      if (slideTween) slideTween.kill();
      if (animate) {
        slideTween = gsap.to(track, {
          x: 0,
          xPercent: -activeExitIndex * 100,
          duration: 0.44,
          ease: 'power3.out',
          overwrite: 'auto',
        });
      } else {
        gsap.set(track, { x: 0, xPercent: -activeExitIndex * 100 });
      }
    }

    if (changed) {
      if (playSound) audio.playTap(700);
      if (notifyScene) onSelectExit?.(EXITS[activeExitIndex].id);

      const activeSlide = slides[activeExitIndex];
      const bgImg = activeSlide?.querySelector('.dest-bg-img');
      const scanLine = activeSlide?.querySelector('.dest-route-scan');
      if (bgImg) {
        gsap.fromTo(bgImg, { scale: 1.1 }, { scale: 1.02, duration: 0.72, ease: 'power2.out' });
      }
      if (scanLine) {
        gsap.fromTo(
          scanLine,
          { xPercent: -110, opacity: 0.9 },
          { xPercent: 120, opacity: 0, duration: 0.52, ease: 'power2.inOut' }
        );
      }
    }
  }

  function wirePanelHandlers() {
    // Multi-page pill dots: tap any dot to glide straight to that destination
    panelHost.querySelectorAll('.dest-page-dot[data-exit-idx]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.exitIdx);
        goToDestinationSlide(idx, { notifyScene: true, playSound: true, animate: true });
      });
    });

    // Swipeable destination deck (drag with mouse/touch OR two-finger horizontal trackpad swipe)
    const swipeCard = document.getElementById('dest-swipe-card');
    const track = document.getElementById('dest-track');
    if (swipeCard && track) {
      // Normalize initial GSAP xPercent state cleanly
      gsap.set(track, { x: 0, xPercent: -activeExitIndex * 100 });

      let dragging = false;
      let captured = false;
      let startX = 0;
      let startY = 0;
      let lastDx = 0;
      let startTime = 0;

      swipeCard.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('a, button')) return;
        dragging = true;
        captured = false;
        startX = e.clientX;
        startY = e.clientY;
        lastDx = 0;
        startTime = performance.now();
        if (slideTween) slideTween.kill();
      });

      swipeCard.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        if (!captured) {
          if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
          if (Math.abs(dy) > Math.abs(dx) * 1.2) {
            dragging = false;
            return;
          }
          captured = true;
          swipeCard.classList.add('is-dragging');
          try {
            swipeCard.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }

        // Rubber-band resistance past first/last slide
        let effectiveDx = dx;
        if ((activeExitIndex === 0 && dx > 0) || (activeExitIndex === EXITS.length - 1 && dx < 0)) {
          effectiveDx = dx * 0.28;
        }
        lastDx = dx;
        gsap.set(track, { x: effectiveDx, xPercent: -activeExitIndex * 100 });
      });

      const endDrag = (e) => {
        if (!dragging) return;
        dragging = false;
        swipeCard.classList.remove('is-dragging');
        if (captured) {
          try {
            swipeCard.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }

        const cardW = swipeCard.clientWidth || 320;
        const dt = Math.max(16, performance.now() - startTime);
        const velocity = lastDx / dt; // px/ms
        let targetIdx = activeExitIndex;

        if (lastDx < -cardW * 0.16 || (lastDx < -24 && velocity < -0.25)) {
          targetIdx = Math.min(EXITS.length - 1, activeExitIndex + 1);
        } else if (lastDx > cardW * 0.16 || (lastDx > 24 && velocity > 0.25)) {
          targetIdx = Math.max(0, activeExitIndex - 1);
        }

        goToDestinationSlide(targetIdx, {
          notifyScene: targetIdx !== activeExitIndex,
          playSound: targetIdx !== activeExitIndex,
          animate: true,
        });
      };

      swipeCard.addEventListener('pointerup', endDrag);
      swipeCard.addEventListener('pointercancel', endDrag);

      // Two-finger horizontal trackpad swipe support
      let wheelCooldown = 0;
      swipeCard.addEventListener(
        'wheel',
        (e) => {
          if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Math.abs(e.deltaX) < 14) return;
          const now = performance.now();
          if (now < wheelCooldown) return;
          wheelCooldown = now + 420;
          if (e.deltaX > 0 && activeExitIndex < EXITS.length - 1) {
            goToDestinationSlide(activeExitIndex + 1);
          } else if (e.deltaX < 0 && activeExitIndex > 0) {
            goToDestinationSlide(activeExitIndex - 1);
          }
        },
        { passive: true }
      );
    }

    // Inside the Places/Exits visual grid, tapping "Route" locks that exit on the highway & returns smoothly to Nav!
    panelHost.querySelectorAll('[data-route-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.routeIdx);
        activeExitIndex = idx;
        activeApp = 'home';
        screenEl.dataset.mobileApp = 'home';
        audio.playTap(740);
        updateDock();
        renderTopCard({ animate: true, dir: -1, routeScan: true });
        onSelectExit?.(EXITS[idx].id);
        showToast(`Routed to ${EXITS[idx].fullLabel}`);
      });
    });

    const copyHandler = async () => {
      audio.playTap(780);
      try {
        await navigator.clipboard.writeText('nitinkarki.22@gmail.com');
      } catch {
        // ignore
      }
      showToast('Copied nitinkarki.22@gmail.com');
    };
    document.getElementById('btn-copy-email')?.addEventListener('click', copyHandler);
  }

  /**
   * Render the active right-side card with silky Apple/visionOS GSAP spring + blur + slide transition,
   * plus a luminous Tesla route-lock sweep & background Ken-Burns cross-zoom when picking a destination!
   */
  function renderTopCard({ animate = false, dir = 1, routeScan = false } = {}) {
    if (activeTransition) {
      activeTransition.kill();
      activeTransition = null;
    }

    const oldView = panelHost.firstElementChild;
    const mountNew = () => {
      panelHost.innerHTML = buildPanelMarkup(activeApp);
      wirePanelHandlers();

      const newView = panelHost.firstElementChild;
      if (!animate || !newView) return;

      const activeScope = newView.querySelector('.dest-slide.is-active') || newView;
      const items = activeScope.querySelectorAll('.stagger-item');
      const bgImg = activeScope.querySelector('.dest-bg-img');
      const scanLine = activeScope.querySelector('.dest-route-scan');

      const tl = gsap.timeline();
      tl.fromTo(
        newView,
        {
          opacity: 0,
          x: dir * 18,
          scale: 0.965,
          filter: 'blur(6px)',
        },
        {
          opacity: 1,
          x: 0,
          scale: 1,
          filter: 'blur(0px)',
          duration: 0.34,
          ease: 'power3.out',
          clearProps: 'filter,transform',
        }
      );

      if (bgImg) {
        tl.fromTo(
          bgImg,
          { scale: 1.14 },
          { scale: 1.02, duration: 0.75, ease: 'power2.out' },
          0
        );
      }

      if (routeScan && scanLine) {
        tl.fromTo(
          scanLine,
          { xPercent: -110, opacity: 0.9 },
          { xPercent: 120, opacity: 0, duration: 0.52, ease: 'power2.inOut' },
          0.04
        );
      }

      if (items.length > 0) {
        tl.fromTo(
          items,
          { opacity: 0, y: 8 },
          {
            opacity: 1,
            y: 0,
            duration: 0.28,
            stagger: 0.045,
            ease: 'power2.out',
            clearProps: 'transform',
          },
          0.06
        );
      }
      activeTransition = tl;
    };

    if (animate && oldView) {
      activeTransition = gsap.to(oldView, {
        opacity: 0,
        x: -dir * 14,
        scale: 0.97,
        filter: 'blur(5px)',
        duration: 0.16,
        ease: 'power2.in',
        onComplete: mountNew,
      });
    } else {
      mountNew();
    }
  }

  // Bottom CarPlay/Tesla Dock icons
  dockButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.dock;
      audio.playTap(660);

      const prevApp = activeApp;
      let nextApp = target;
      if (target === 'home') {
        nextApp = 'home';
      } else if (activeApp === target) {
        nextApp = 'home';
      } else {
        nextApp = target;
      }
      if (!isMobileSplit) {
        setFocus(true);
      }

      if (nextApp === prevApp) return;

      const dir = APP_ORDER.indexOf(nextApp) >= APP_ORDER.indexOf(prevApp) ? 1 : -1;
      activeApp = nextApp;
      screenEl.dataset.mobileApp = activeApp;

      // Subtle tactile bounce on tapped dock icon
      gsap.fromTo(btn, { scale: 0.88 }, { scale: 1, duration: 0.36, ease: 'back.out(2.2)' });

      if (activeApp !== 'map') {
        renderTopCard({ animate: true, dir });
      }
      updateDock();
    });
  });

  // Vibe / Drive Mode switcher pills
  vibeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.vibe;
      const biome = BIOMES[id];
      audio.playTap(biome?.ready ? 720 : 480);
      if (!biome?.ready) {
        showToast(`${biome?.label || id} · Coming in Milestone 2`);
        return;
      }
      vibeButtons.forEach((b) => b.classList.toggle('active', b.dataset.vibe === id));
    });
  });

  // CarPlay / Spotify Now Playing Controls
  playBtn.addEventListener('click', async () => {
    const playing = await audio.togglePlay();
    playBtn.classList.toggle('playing', playing);
    eqBarsEl?.classList.toggle('playing', playing);
    playBtn.setAttribute('aria-pressed', String(playing));
    playBtn.setAttribute('aria-label', playing ? 'Pause Golden Coast' : 'Play Golden Coast');
    playBtn.innerHTML = playing
      ? `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="3.2" y="2.5" width="3.4" height="11" rx="1"/><rect x="9.4" y="2.5" width="3.4" height="11" rx="1"/></svg>`
      : `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M4.4 2.5a.7.7 0 0 1 1.06-.6l8.1 5.5a.7.7 0 0 1 0 1.2l-8.1 5.5a.7.7 0 0 1-1.06-.6V2.5z"/></svg>`;
  });

  prevBtn.addEventListener('click', () => {
    audio.restart();
  });

  nextBtn.addEventListener('click', () => {
    audio.playTap(520);
    showToast('More mood tracks unlock in Milestone 2');
  });

  scrubTrack.addEventListener('click', (e) => {
    const r = scrubTrack.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    audio.seek(ratio);
  });

  function updateClock() {
    if (!clockEl) return;
    const now = new Date();
    clockEl.textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  updateClock();
  setInterval(updateClock, 15000);

  renderTopCard({ animate: false });
  updateDock();

  return {
    syncRect(rect, telemetry, elapsed) {
      const mobile = Boolean(telemetry?.mobileSplit);
      if (mobile !== isMobileSplit) {
        isMobileSplit = mobile;
        screenEl.classList.toggle('mobile-split', mobile);
        if (mobile) {
          screenEl.style.left = '';
          screenEl.style.top = '';
          screenEl.style.width = '';
          screenEl.style.height = '';
          screenEl.style.removeProperty('--screen-unit');
          screenEl.dataset.mobileApp = activeApp;
        } else if (activeApp === 'map') {
          activeApp = 'home';
          screenEl.dataset.mobileApp = 'home';
          renderTopCard({ animate: false });
          updateDock();
        }
      }

      if (!mobile && rect) {
        screenEl.style.left = `${rect.left}px`;
        screenEl.style.top = `${rect.top}px`;
        screenEl.style.width = `${rect.width}px`;
        screenEl.style.height = `${rect.height}px`;
        screenEl.style.setProperty('--screen-unit', `${rect.width / 760}px`);
      }

      if (!screenEl.classList.contains('ready')) {
        screenEl.classList.add('ready');
      }

      if (telemetry) {
        if (speedEl) speedEl.textContent = `${telemetry.speedMph}`;
        if (speedMobileEl) speedMobileEl.textContent = `${telemetry.speedMph} MPH`;
        const p = telemetry.powerNormalized ?? 0;
        if (powerAccelEl) powerAccelEl.style.width = `${Math.max(6, Math.max(0, p) * 100).toFixed(1)}%`;
        if (powerRegenEl) powerRegenEl.style.width = `${(Math.max(0, -p) * 100).toFixed(1)}%`;
      }

      const { currentTime, duration, ratio } = audio.getProgress();
      if (scrubFill) scrubFill.style.width = `${(ratio * 100).toFixed(2)}%`;
      if (timeCurEl) timeCurEl.textContent = formatTime(currentTime);
      if (timeDurEl) timeDurEl.textContent = formatTime(duration);

      if (!mobile || activeApp === 'map') {
        globe.draw(elapsed);
      }
    },

    onActiveExitChange(exit) {
      const idx = EXITS.findIndex((e) => e.id === exit.id);
      if (idx >= 0 && activeApp === 'home' && idx !== activeExitIndex) {
        goToDestinationSlide(idx, { notifyScene: false, playSound: false, animate: true });
      }
    },
  };
}
