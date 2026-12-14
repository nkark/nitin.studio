import './styles.css';
import { BIOMES } from './biomes/biomes.js';
import { createAudioEngine } from './audio/audioEngine.js';
import { createCabinScene } from './scene/createCabinScene.js';
import { createScreenController } from './ui/screenController.js';

async function boot() {
  const canvas = document.getElementById('scene');
  const loader = document.getElementById('loader');
  const hintEl = document.getElementById('cruise-hint');

  const audio = createAudioEngine(BIOMES['golden-coast'].audioUrl);
  let cabinScene = null;

  const screenUI = createScreenController({
    audio,
    onFocusModeChange(focused) {
      cabinScene?.setFocusMode(focused);
    },
    onSelectExit(exitId) {
      cabinScene?.focusExit(exitId);
    },
  });

  const startTime = performance.now();

  try {
    cabinScene = await createCabinScene(canvas, {
      onScreenRect(rect, telemetry) {
        const elapsed = (performance.now() - startTime) / 1000;
        screenUI.syncRect(rect, telemetry, elapsed);
      },
      onActiveExitChange(exit) {
        screenUI.onActiveExitChange(exit);
      },
    });

    console.info(`[nitin.studio] Renderer ready (${cabinScene.backend})`);
    window.__NITIN_BACKEND__ = cabinScene.backend;

    // Fade out loading veil cleanly after first couple rendered frames
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        loader?.classList.add('done');
      });
    });

    // Dismiss subtle scroll hint after first interaction or 9s
    const hideHint = () => hintEl?.classList.add('hidden');
    window.addEventListener('wheel', hideHint, { once: true, passive: true });
    setTimeout(hideHint, 9000);
  } catch (err) {
    console.error('[nitin.studio] Failed to initialize 3D scene:', err);
    if (loader) {
      loader.innerHTML = `
        <div class="loader-inner">
          <div class="loader-title">nitin.studio</div>
          <div class="loader-sub">WebGPU / WebGL unavailable in this browser</div>
          <a href="https://sunland.nitin.studio/" style="color:#f0c97a;margin-top:8px;">Enter Sunland ↗</a>
        </div>
      `;
    }
  }
}

boot();
