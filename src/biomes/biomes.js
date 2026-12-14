/**
 * Modular biome / mood configuration for nitin.studio.
 * Milestone 1 ships "golden-coast" fully realized; the other 3 moods are wired
 * into the data model and UI selector ready for Milestone 2 expansion.
 */

export const EXITS = [
  {
    id: 'sunland',
    code: 'EXIT 01',
    shortNum: '01',
    name: 'SUNLAND',
    fullLabel: 'EXIT 01 · SUNLAND',
    subtitle: 'Open-world 3D survival & adventure sandbox',
    url: 'https://sunland.nitin.studio/',
    image: '/assets/dest-sunland.jpg',
    distanceMi: '0.4 MI',
    etaText: '1 min',
    accent: '#f0c97a',
    cta: 'Go',
    badge: 'Flagship Game',
  },
  {
    id: 'lantern-cove',
    code: 'EXIT 02',
    shortNum: '02',
    name: 'LANTERN COVE',
    fullLabel: 'EXIT 02 · LANTERN COVE',
    subtitle: 'Living Street — a watchable miniature town',
    url: 'https://city.nitin.studio/',
    image: '/assets/dest-lantern-cove.jpg',
    distanceMi: '1.8 MI',
    etaText: '3 min',
    accent: '#9bd2b8',
    cta: 'Go',
    badge: 'Living Miniature',
  },
];

export const BIOMES = {
  'golden-coast': {
    id: 'golden-coast',
    label: 'Golden Coast',
    tabLabel: 'Golden Coast',
    trackTitle: 'GOLDEN COAST',
    trackSubtitle: 'Lyria 3.5 · San Diego PCH Cruise',
    audioUrl: '/audio/golden-coast.mp3',
    ready: true,
    sky: {
      zenith: '#286eb8',
      mid: '#6ba7d9',
      horizon: '#f5e2bf',
      sunColor: '#ffefd0',
      sunDir: [0.64, 0.13, -0.76],
      fogColor: '#cedce6',
      fogNear: 120,
      fogFar: 560,
    },
    lights: {
      sunColor: '#ffe5bd',
      sunIntensity: 3.0,
      hemiSky: '#9bc7eb',
      hemiGround: '#a8845d',
      hemiIntensity: 1.25,
      cabinFill: '#d6e5f2',
      cabinFillIntensity: 0.95,
      ambientLed: '#f0cf95',
      ambientLedIntensity: 1.45,
    },
    ui: {
      accent: '#f0c97a',
      accentGlow: 'rgba(240, 201, 122, 0.32)',
      mapRouteColor: '#f6d58b',
    },
    statusTicker: [
      'AUTOPILOT · COASTAL HWY',
      'FSD v14 · VIBING TO SAN DIEGO',
      'ETA TO LA JOLLA: EVENTUALLY',
      'CABIN 69° · NO WHEEL NEEDED',
    ],
  },
  alpine: {
    id: 'alpine',
    label: 'Himalayan Dusk',
    tabLabel: 'Alpine',
    trackTitle: 'ALPINE DUSK',
    trackSubtitle: 'Milestone 2 · Nepal Alpenglow Pass',
    audioUrl: null,
    ready: false,
  },
  sonoran: {
    id: 'sonoran',
    label: 'Sonoran Dusk',
    tabLabel: 'Sonoran',
    trackTitle: 'SONORAN DUSK',
    trackSubtitle: 'Milestone 2 · Arizona Desert Sunset',
    audioUrl: null,
    ready: false,
  },
  rain: {
    id: 'rain',
    label: 'Midnight Rain',
    tabLabel: 'Rain',
    trackTitle: 'MIDNIGHT RAIN',
    trackSubtitle: 'Milestone 2 · 1 AM Coastal Skyline',
    audioUrl: null,
    ready: false,
  },
};

export const BIOME_ORDER = ['golden-coast', 'alpine', 'sonoran', 'rain'];
