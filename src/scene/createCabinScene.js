import * as THREE from 'three/webgpu';
import { pass, uniform } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import gsap from 'gsap';
import { createRenderer } from './createRenderer.js';
import { createCoastalEnvTexture, createSkyDome, createPacificOcean } from './createSkyAndOcean.js';
import { createHighwayWorld } from './createHighwayWorld.js';
import { loadCybercab } from './loadCybercab.js';
import { BIOMES } from '../biomes/biomes.js';

/**
 * Master Three.js WebGPU scene orchestrating:
 * - Calibrated Cybercab passenger camera (matched to docs/concept-keyart-cybercab.png)
 * - Endless San Diego Golden Coast highway, bluffs, palms, Pacific Ocean & gantries
 * - Blender-authored symmetrical Cybercab cabin with subtle air-suspension breathing & parallax
 * - Smooth wheel-scroll velocity surge + Focus camera zoom + exact 21-inch UI projection
 */
export async function createCabinScene(canvas, callbacks = {}) {
  const biome = BIOMES['golden-coast'];
  const { renderer, backend } = await createRenderer(canvas);

  const scene = new THREE.Scene();
  // Warm golden-hour coastal aerial perspective so distant San Diego headlands & ranges blend naturally
  scene.fog = new THREE.Fog('#e6d7c1', 155, 620);

  // Coastal sky equirectangular environment map so brushed titanium dash, display bezel,
  // highway guardrails, and gantries reflect real California sky & warm horizon light!
  const envTex = createCoastalEnvTexture(biome);
  scene.environment = envTex;
  scene.environmentIntensity = 0.88;

  // Calibrated passenger camera matching blender/build_cybercab.py (0, 1.20, 0), pitch -3.8 deg, vFOV 56
  const camera = new THREE.PerspectiveCamera(
    56,
    window.innerWidth / window.innerHeight,
    0.05,
    900
  );

  // Rig hierarchy: cabinRig stays locked at car world origin (0, 0, 0) while highway streams past!
  const cabinRig = new THREE.Group();
  scene.add(cabinRig);

  // Wide-angle panoramic seated passenger camera matched to true Cybercab cabin proportions:
  // Wide windshield (~3x screen width), generous left & right side windows, open footwell!
  const baseCamPos = new THREE.Vector3(0, 1.31, 0.24);
  const mobileCamPos = new THREE.Vector3(0, 1.24, 0);
  const basePitch = THREE.MathUtils.degToRad(-4.6);
  const mobilePitch = THREE.MathUtils.degToRad(-3.8);
  const focusPitch = THREE.MathUtils.degToRad(-5.2);
  camera.position.copy(baseCamPos);
  camera.rotation.order = 'YXZ';
  camera.rotation.x = basePitch;

  // Dynamic lighting tuned for San Diego Golden Coast afternoon sun
  const hemi = new THREE.HemisphereLight(
    biome.lights.hemiSky,
    biome.lights.hemiGround,
    biome.lights.hemiIntensity
  );
  scene.add(hemi);

  const sunLight = new THREE.DirectionalLight(
    biome.lights.sunColor,
    biome.lights.sunIntensity
  );
  const [sx, sy, sz] = biome.sky.sunDir;
  sunLight.target.position.set(0, 0, -52);
  sunLight.position.set(sx * 120, sy * 120, -52 + sz * 120);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -48;
  sunLight.shadow.camera.right = 48;
  sunLight.shadow.camera.top = 48;
  sunLight.shadow.camera.bottom = -48;
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 260;
  sunLight.shadow.camera.updateProjectionMatrix();
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.04;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Soft overhead cabin sky bounce so the brushed metal dash & A-pillars read richly
  const cabinFill = new THREE.PointLight(
    biome.lights.cabinFill,
    biome.lights.cabinFillIntensity,
    3.5
  );
  cabinFill.position.set(0.25, 1.48, -0.22);
  cabinRig.add(cabinFill);

  // Warm sunlit rim grazing the brushed-metal dash from the right windshield
  const dashSunRim = new THREE.PointLight('#ffe2b4', 0.95, 3.0);
  dashSunRim.position.set(0.75, 1.28, -0.58);
  cabinRig.add(dashSunRim);

  // Subtle warm footwell ambient bounce so the open Cybercab legroom & floor mats read richly
  const footwellFill = new THREE.PointLight('#ffdcb0', 0.46, 1.9);
  footwellFill.position.set(0, 0.80, -0.76);
  cabinRig.add(footwellFill);

  // Shared GPU travel offset uniform (drives ocean scroll & crisp asphalt lane motion!)
  const uTravelZ = uniform(0);

  // Build Sky Dome, Pacific Ocean, Endless Highway World, and Cybercab Cabin in parallel
  const sky = createSkyDome(biome);
  if (sky.uniforms?.uFogColor) {
    sky.uniforms.uFogColor.value.set('#e6d7c1');
  }
  scene.add(sky.mesh);

  const ocean = createPacificOcean(biome, uTravelZ);
  scene.add(ocean.mesh);

  const [highway, cybercab] = await Promise.all([
    createHighwayWorld(biome, uTravelZ),
    loadCybercab(biome),
  ]);

  scene.add(highway.root);

  // Keep Cybercab cabin interior shadow-free so brushed metal & Alcantara stay pristine without shadow acne
  cybercab.cabinRoot.traverse((obj) => {
    if (obj.isMesh) {
      obj.castShadow = false;
      obj.receiveShadow = false;
    }
  });
  cabinRig.add(cybercab.cabinRoot);

  // Three.js WebGPU RenderPipeline with selective HDR cinematic bloom:
  // Threshold 0.96 selectively catches crimson EV taillights, golden ocean sun sparkles,
  // solar glare, and the Cybercab's warm ambient LED strip without washing out sky or dashboard.
  let postProcessing = null;
  let usePostProcessing = true;
  let postProcessingFallbackLogged = false;
  try {
    postProcessing = new THREE.RenderPipeline(renderer);
    const scenePass = pass(scene, camera);
    const scenePassColor = scenePass.getTextureNode('output');
    const bloomPass = bloom(scenePassColor, 0.22, 0.50, 0.96);
    postProcessing.outputNode = scenePassColor.add(bloomPass);
  } catch (err) {
    usePostProcessing = false;
    postProcessingFallbackLogged = true;
    console.warn('WebGPU RenderPipeline unavailable, using direct renderer.render:', err);
  }

  // Interactive camera & cruise state
  const state = {
    baseSpeed: 22.0,       // Smooth ~55-68 MPH coastal autopilot feel
    speedBoost: 0,         // Wheel-scroll acceleration surge
    currentSpeed: 22.0,
    travelDist: 0,
    pointerX: 0,
    pointerY: 0,
    smoothPtrX: 0,
    smoothPtrY: 0,
    focusAmount: 0,        // 0 = Cruise (1.5x default), 1 = Focus zoom (~1.8x reading mode)
    isFocused: false,
    reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    lastExitId: null,
  };

  // Subtle pointer parallax inside the Cybercab cabin
  window.addEventListener('pointermove', (e) => {
    state.pointerX = (e.clientX / window.innerWidth - 0.5) * 2;
    state.pointerY = (e.clientY / window.innerHeight - 0.5) * 2;
  }, { passive: true });

  // Scroll up accelerates forward; scroll down gently eases into regen braking!
  window.addEventListener('wheel', (e) => {
    // Let scrollable panels inside the 21-inch display scroll normally when hovered
    if (e.target.closest?.('.screen-scroll')) return;
    // Ignore horizontal trackpad swipes (used for swiping destination cards)
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const impulse = THREE.MathUtils.clamp(-e.deltaY * 0.06, -12, 34);
    state.speedBoost = THREE.MathUtils.clamp(state.speedBoost + impulse, -10, 44);
  }, { passive: true });

  function isMobileSplitViewport() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    return w <= 820 || w / h < 0.96;
  }

  function setFocusMode(focused) {
    if (isMobileSplitViewport()) {
      state.isFocused = false;
      state.focusAmount = 0;
      return;
    }
    state.isFocused = Boolean(focused);
    gsap.to(state, {
      focusAmount: state.isFocused ? 1 : 0,
      duration: 0.72,
      ease: 'power3.inOut',
    });
  }

  // Display physical constants (from blender/build_cybercab.py) for exact viewport clamping
  const SCREEN_Z = -0.550;
  const SCREEN_BASE_DIST = baseCamPos.z - SCREEN_Z; // 0.710m wide-angle sit-back distance
  const SCREEN_OUTER_W = 0.540;
  const SCREEN_OUTER_H = 0.308;

  /**
   * Compute wide panoramic Cruise FOV (showing windshield + generous left & right side windows
   * on BOTH 16:9 widescreen and 1:1 square viewports) and safe Focus zoom limits so the
   * 21-inch display NEVER clips any edge when zoomed in.
   */
  function computeViewportCameraLimits(w, h) {
    const aspect = w / h;
    // Target ~104 deg horizontal FOV on widescreen (70 deg vFOV on 16:9) and up to 85 deg vFOV
    // on square viewports so both A-pillars & side windows open up cleanly in every window shape!
    const targetHalfH = Math.tan(THREE.MathUtils.degToRad(52)) / aspect;
    const cruiseFov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(targetHalfH)), 68, 85);

    // Focus reading mode gently narrows FOV to a crisp distortion-free lens
    const minFocusTanV = SCREEN_OUTER_W / (2 * 0.56 * aspect * 0.86);
    const focusFov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(minFocusTanV)), 54, 68);

    // At interactive Focus zoom, keep projected display <= 88% viewport width AND <= 82% viewport height
    const tanHalfV = Math.tan(THREE.MathUtils.degToRad(focusFov * 0.5));
    const minDistW = SCREEN_OUTER_W / (2 * tanHalfV * aspect * 0.88);
    const minDistH = SCREEN_OUTER_H / (2 * tanHalfV * 0.82);
    const safeMinDist = Math.max(minDistW, minDistH, 0.45);
    const maxSafeZoom = Math.max(0, SCREEN_BASE_DIST - safeMinDist);

    return { cruiseFov, focusFov, maxSafeZoom };
  }

  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const mobileSplit = isMobileSplitViewport();

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;

    cybercab.setDisplayVisible(!mobileSplit);

    if (mobileSplit) {
      // Frame the panoramic Cybercab windshield + highway cleanly in the TOP 50% of the phone!
      state.isFocused = false;
      state.focusAmount = 0;
      camera.fov = 66;
      camera.setViewOffset(w, h, 0, Math.round(h * 0.21), w, h);
    } else {
      camera.clearViewOffset();
      const { cruiseFov, focusFov } = computeViewportCameraLimits(w, h);
      camera.fov = THREE.MathUtils.lerp(cruiseFov, focusFov, state.focusAmount);
    }
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  let rafId = 0;
  let prevTime = performance.now();
  let elapsed = 0;

  function frame(now) {
    rafId = requestAnimationFrame(frame);
    const dt = Math.min((now - prevTime) / 1000, 0.05);
    prevTime = now;
    elapsed += dt;

    // Smoothly decay wheel scroll boost back to serene autopilot cruise
    state.speedBoost *= Math.exp(-dt * 2.2);
    const targetSpeed = state.reducedMotion ? 5.5 : Math.max(8, state.baseSpeed + state.speedBoost);
    state.currentSpeed += (targetSpeed - state.currentSpeed) * Math.min(1, dt * 6);
    state.travelDist += state.currentSpeed * dt;
    uTravelZ.value = state.travelDist;

    // Update endless highway corridor & passing exits
    const { activeExit, nearestDist } = highway.update(dt, state.currentSpeed, elapsed);
    if (activeExit && activeExit.id !== state.lastExitId) {
      state.lastExitId = activeExit.id;
      callbacks.onActiveExitChange?.(activeExit);
    }

    // Smooth passenger parallax + ultra-subtle EV air-suspension breathing
    const ptrScale = state.reducedMotion ? 0 : 1 - state.focusAmount * 0.75;
    state.smoothPtrX += (state.pointerX - state.smoothPtrX) * Math.min(1, dt * 4.5);
    state.smoothPtrY += (state.pointerY - state.smoothPtrY) * Math.min(1, dt * 4.5);

    const breatheY = state.reducedMotion ? 0 : Math.sin(elapsed * 1.45) * 0.0022 + Math.sin(elapsed * 3.1) * 0.0008;
    const roadRoll = state.reducedMotion ? 0 : Math.sin(elapsed * 0.72) * 0.0028;

    // Sit-back wide-angle cruise by default; glides smoothly forward into Focus when interacting with screen!
    const mobileSplit = isMobileSplitViewport();
    const { cruiseFov, focusFov, maxSafeZoom } = computeViewportCameraLimits(
      window.innerWidth,
      window.innerHeight
    );

    if (mobileSplit) {
      camera.position.set(
        mobileCamPos.x + state.smoothPtrX * 0.014 * ptrScale,
        mobileCamPos.y + breatheY,
        mobileCamPos.z
      );
      camera.rotation.x = mobilePitch;
      camera.rotation.y = -state.smoothPtrX * 0.014 * ptrScale;
      camera.rotation.z = roadRoll * ptrScale;
    } else {
      const f = state.focusAmount;
      const zoomZ = -maxSafeZoom * f;
      const zoomY = -0.195 * f; // lean gently down & forward to center the 21-inch display in Focus

      camera.position.set(
        baseCamPos.x + state.smoothPtrX * 0.022 * ptrScale,
        baseCamPos.y + zoomY + breatheY - state.smoothPtrY * 0.010 * ptrScale,
        baseCamPos.z + zoomZ
      );
      camera.rotation.x = THREE.MathUtils.lerp(basePitch, focusPitch, f) - state.smoothPtrY * 0.014 * ptrScale;
      camera.rotation.y = -state.smoothPtrX * 0.022 * ptrScale;
      camera.rotation.z = roadRoll * ptrScale;
    }

    // Smoothly blend wide panoramic Cruise FOV -> crisp Focus FOV + subtle speed FOV surge
    const baseFov = mobileSplit ? 66 : THREE.MathUtils.lerp(cruiseFov, focusFov, state.focusAmount);
    const speedFovBoost = Math.max(0, state.currentSpeed - state.baseSpeed) * 0.09;
    const targetFov = baseFov + speedFovBoost;
    if (Math.abs(camera.fov - targetFov) > 0.01) {
      camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 8);
      camera.updateProjectionMatrix();
    }

    camera.updateMatrixWorld();

    // Project exact 3D display corners on desktop, or pass mobileSplit flag for portrait console
    const rect = mobileSplit
      ? null
      : cybercab.projectScreenRect(camera, window.innerWidth, window.innerHeight);
    callbacks.onScreenRect?.(rect, {
      mobileSplit,
      speedMph: Math.round(state.currentSpeed * 2.95),
      powerNormalized: THREE.MathUtils.clamp((state.currentSpeed - state.baseSpeed) / 26, -0.5, 1),
      nearestDist,
      travelDist: state.travelDist,
    });

    if (usePostProcessing && postProcessing) {
      try {
        postProcessing.render();
      } catch (err) {
        usePostProcessing = false;
        if (!postProcessingFallbackLogged) {
          postProcessingFallbackLogged = true;
          console.warn('WebGPU RenderPipeline.render failed, falling back to renderer.render:', err);
        }
        renderer.render(scene, camera);
      }
    } else {
      renderer.render(scene, camera);
    }
  }

  rafId = requestAnimationFrame(frame);

  return {
    backend,
    setFocusMode,
    focusExit(exitId) {
      highway.focusExit(exitId);
      // Tactile little autopilot surge when routing to a new exit!
      state.speedBoost = Math.min(26, Math.max(state.speedBoost, 11));
    },
    dispose() {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      postProcessing?.dispose?.();
      renderer.dispose();
    },
  };
}
