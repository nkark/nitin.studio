import { defineConfig } from 'vite';

export default defineConfig({
  base: '/',
  build: {
    target: 'esnext',
    outDir: 'dist',
    assetsInlineLimit: 4096,
  },
  optimizeDeps: {
    exclude: [
      'three/webgpu',
      'three/tsl',
      'three/addons/tsl/display/BloomNode.js',
    ],
  },
});
