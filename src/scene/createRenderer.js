import * as THREE from 'three/webgpu';

/**
 * Initialize Three.js WebGPURenderer with automatic WebGL 2 fallback.
 * Returns { renderer, backend } so diagnostics can report WebGPU vs WebGL.
 */
export async function createRenderer(canvas) {
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });

  await renderer.init();

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = false; // Crisp artistic shading without heavy shadow-map stall

  const isWebGPU = Boolean(renderer.backend?.isWebGPUBackend);
  return {
    renderer,
    backend: isWebGPU ? 'WebGPU' : 'WebGL 2',
  };
}
