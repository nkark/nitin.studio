import * as THREE from 'three/webgpu';
import {
  Fn,
  cameraPosition,
  clamp,
  color,
  cos,
  dot,
  float,
  length,
  mix,
  modelPosition,
  mx_fractal_noise_float,
  mx_noise_float,
  normalMap,
  normalWorld,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  texture,
  time,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createAsphaltMaterial } from './createSkyAndOcean.js';
import { EXITS } from '../biomes/biomes.js';

const SEGMENT_LENGTH = 90;
const NUM_SEGMENTS = 6; // 540m seamless looping coastal corridor
const TOTAL_LOOP = SEGMENT_LENGTH * NUM_SEGMENTS;
const ROAD_LEN = 520;
const ROAD_Z_SHIFT = ROAD_LEN * 0.44;
const CLIFF_WIDTH = 62;
const CLIFF_CENTER_X = -41.5;

/**
 * Compute gentle scenic coastal highway curve offset X(z) for a given z ahead of car.
 * Note: z is negative forward in Three.js (-z = distance ahead).
 */
export function roadCurveX(z) {
  const dist = Math.max(0, -z);
  // Subtle sweeping California coastal curve matching the key art
  return Math.sin(dist * 0.0042) * 5.2 + Math.pow(Math.min(dist, 280) / 280, 2.2) * 14.0;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function smoothstep01(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function seededRand(seed) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/**
 * Procedural fallback textures so TSL shaders stay rock-solid even if an external PNG
 * is temporarily missing or fails to decode.
 */
function createFallbackSandstoneAlbedo() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c89258';
  ctx.fillRect(0, 0, 512, 512);
  const bands = ['#dfb172', '#c88c4e', '#a36839', '#d4a062', '#8c5530', '#e3ba7c'];
  for (let y = 0; y < 512; y += 6) {
    ctx.fillStyle = bands[(y / 6) % bands.length | 0];
    ctx.globalAlpha = 0.45 + seededRand(y * 0.37) * 0.35;
    ctx.fillRect(0, y, 512, 4 + (seededRand(y * 1.1) * 5 | 0));
  }
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function createFallbackSandstoneNormal() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    const ledge = Math.sin((y / 256) * Math.PI * 16) * 26 + Math.cos((y / 256) * Math.PI * 38) * 14;
    for (let x = 0; x < 256; x++) {
      const idx = (y * 256 + x) * 4;
      const grainX = Math.sin((x / 256) * Math.PI * 12 + y * 0.14) * 14;
      img.data[idx] = clamp01((128 + grainX) / 255) * 255;
      img.data[idx + 1] = clamp01((128 + ledge) / 255) * 255;
      img.data[idx + 2] = 248;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function createFallbackPalmBark() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#7e6a54';
  ctx.fillRect(0, 0, 256, 512);
  for (let y = 0; y < 512; y += 14) {
    ctx.fillStyle = '#5c4b39';
    ctx.fillRect(0, y, 256, 4);
    ctx.fillStyle = '#978168';
    ctx.fillRect(0, y + 4, 256, 3);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function createFallbackPalmFrond() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 512, 512);

  // Central rachis stem
  ctx.strokeStyle = '#6c803b';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(256, 500);
  ctx.lineTo(256, 20);
  ctx.stroke();

  // Feathery pinnate leaflets on both sides
  for (let i = 0; i < 36; i++) {
    const t = i / 35;
    const y = 475 - t * 435;
    const span = Math.sin(t * Math.PI * 0.92 + 0.12) * 220;
    for (const side of [-1, 1]) {
      ctx.strokeStyle = i % 3 === 0 ? '#557332' : '#65843c';
      ctx.lineWidth = 8 - t * 3;
      ctx.beginPath();
      ctx.moveTo(256, y);
      ctx.quadraticCurveTo(256 + side * span * 0.55, y - 18, 256 + side * span, y - 42);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Soft radial elliptical ground-contact ambient occlusion shadow texture for traffic EVs.
 */
function createCarContactShadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 256, 512);

  ctx.save();
  ctx.translate(128, 256);
  ctx.scale(1.0, 2.0);
  const grad = ctx.createRadialGradient(0, 0, 28, 0, 0, 122);
  grad.addColorStop(0.0, 'rgba(8, 10, 14, 0.96)');
  grad.addColorStop(0.55, 'rgba(10, 12, 16, 0.72)');
  grad.addColorStop(0.82, 'rgba(12, 14, 18, 0.24)');
  grad.addColorStop(1.0, 'rgba(12, 14, 18, 0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 122, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

async function loadTextureSafe(loader, url, { srgb = true, repeat = true, anisotropy = 8, fallbackFn }) {
  try {
    const tex = await loader.loadAsync(url);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    tex.anisotropy = anisotropy;
    tex.needsUpdate = true;
    return tex;
  } catch (err) {
    console.warn(`Texture ${url} unavailable, using procedural fallback:`, err?.message || err);
    return fallbackFn();
  }
}

/**
 * Render an ultra-crisp 2K architectural highway gantry sign texture.
 */
function createGantrySignTexture(label) {
  const canvas = document.createElement('canvas');
  canvas.width = 1536;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // Sleek dark architectural matte-slate panel with subtle metallic sheen
  const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
  grad.addColorStop(0, '#3a4249');
  grad.addColorStop(0.5, '#2d343b');
  grad.addColorStop(1, '#242a30');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle top highlight rim & crisp inset hairline frame (matches key art)
  ctx.strokeStyle = 'rgba(235, 240, 244, 0.72)';
  ctx.lineWidth = 7;
  ctx.strokeRect(18, 18, canvas.width - 36, canvas.height - 36);

  // Crisp California architectural sans-serif signage typography
  ctx.fillStyle = '#f5f6f3';
  ctx.font = '600 92px -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 4);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Custom TSL Torrey Pines Sandstone Coastal Cliff & Berm Material:
 * - Tileable stratified sandstone albedo texture + real tangent-space normal map
 * - Macro sunlit golden ochre (#e4b26e) & deep burnt-sienna terracotta (#7c4d2b) stratification
 * - Steepness-aware Southern California coastal chaparral, sage scrub & golden grass edges
 * - Supports rock-locked coordinates on moving cliff segments OR scrolling via uTravelZ on the continuous berm
 */
function createSandstoneCliffMaterial({
  albedoTex,
  normalTex,
  scrollZ = null,
  tileX = 5.5,
  tileZ = 8.5,
  scrollTileMeters = 16.0,
}) {
  const mat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.90,
    metalness: 0.0,
  });

  // True elevation-locked horizontal geological strata UVs (prevents slope stretching!)
  const makeStrataUV = () => {
    const rp = scrollZ
      ? vec3(positionWorld.x, positionWorld.y, positionWorld.z.sub(scrollZ))
      : positionLocal;
    return vec2(rp.z.mul(0.048).add(rp.x.mul(0.022)), rp.y.mul(0.115));
  };

  mat.colorNode = Fn(() => {
    // Rock-locked local coords on streaming cliff segments (prevents texture swimming!)
    // or travel-scrolled world coords on the stationary continuous cliff-base berm.
    const rp = scrollZ
      ? vec3(positionWorld.x, positionWorld.y, positionWorld.z.sub(scrollZ))
      : positionLocal;
    const nw = normalWorld;

    const texAlbedo = texture(albedoTex, makeStrataUV()).rgb;

    // Sedimentary sandstone stratification + eroded vertical rainwater rills
    const warp = mx_noise_float(vec3(rp.x.mul(0.075), rp.y.mul(0.11), rp.z.mul(0.075))).mul(1.65);
    const strata = mx_fractal_noise_float(
      vec3(rp.x.mul(0.045), rp.y.mul(0.88).add(warp), rp.z.mul(0.045)),
      4,
      2.15,
      0.56
    );
    const gully = mx_fractal_noise_float(
      vec3(rp.x.mul(0.26), rp.y.mul(0.14), rp.z.mul(0.26)),
      3,
      2.05,
      0.52
    );
    const micro = mx_noise_float(vec3(rp.x.mul(0.92), rp.y.mul(1.35), rp.z.mul(0.92))).mul(0.07);

    const sandstoneBright = color('#e4b26e'); // sunlit Torrey Pines golden ochre
    const sandstoneWarm = color('#c68a4c');   // warm coastal bluff sandstone
    const sandstoneDeep = color('#7c4d2b');   // burnt-sienna terracotta crevices

    let macroRock = mix(sandstoneWarm, sandstoneBright, smoothstep(-0.10, 0.44, strata));
    macroRock = mix(sandstoneDeep, macroRock, smoothstep(-0.56, 0.08, strata.add(gully.mul(0.46))));

    // Fuse crisp sandstone texture detail with macro sedimentary variation
    let rock = mix(macroRock, texAlbedo.mul(macroRock.mul(1.38)), float(0.58));
    rock = rock.add(vec3(micro));

    // Steepness-aware coastal chaparral & dry California golden grass edges on flatter benches & crowns
    const upness = clamp(nw.y, 0.0, 1.0);
    const vegNoise = mx_fractal_noise_float(
      vec3(rp.x.mul(0.17), rp.y.mul(0.17), rp.z.mul(0.17)),
      3,
      2.0,
      0.52
    );
    const heightGate = smoothstep(2.4, 5.6, rp.y);
    const slopeFactor = upness.add(vegNoise.mul(0.22));

    const grassMask = smoothstep(0.45, 0.64, slopeFactor).mul(heightGate);
    const chapMask = smoothstep(0.58, 0.80, slopeFactor).mul(heightGate);

    const dryGrass = color('#b89a56');
    const vegDark = color('#344625');
    const vegSage = color('#5d6e3b');
    const chapCol = mix(vegDark, vegSage, smoothstep(-0.26, 0.45, vegNoise));

    let surface = mix(rock, dryGrass, grassMask.mul(0.55));
    surface = mix(surface, chapCol, chapMask);
    return surface;
  })();

  // Real tangent-space normal map aligned to horizontal rock strata so golden sunlight carves deep ledges
  mat.normalNode = normalMap(texture(normalTex, makeStrataUV()), vec2(1.25, 1.25));

  return mat;
}

/**
 * Custom TSL Feathery Palm Frond Material with GPU Pacific Ocean Breeze Wind Sway.
 */
function createPalmCrownMaterial(frondTex, sunDirVec, crownCenterXZ = [0, 0]) {
  const uSunDir = uniform(sunDirVec.clone().normalize());
  const uCrownCenter = uniform(new THREE.Vector2(crownCenterXZ[0], crownCenterXZ[1]));

  const mat = new THREE.MeshStandardNodeMaterial({
    side: THREE.DoubleSide,
    roughness: 0.62,
    metalness: 0.0,
    alphaTest: 0.38,
  });

  mat.colorNode = Fn(() => {
    const baseRgb = texture(frondTex, uv()).rgb;
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const backScatter = pow(clamp(dot(viewDir.negate(), uSunDir), 0.0, 1.0), 2.8);
    const sunGrazing = clamp(dot(normalWorld, uSunDir).mul(0.5).add(0.5), 0.0, 1.0);
    // Warm sunlit chlorophyll translucency along frond edges
    const backlitTint = color('#b4c254').mul(backScatter.mul(0.32).add(sunGrazing.mul(0.08)));
    return baseRgb.mul(vec3(0.97, 1.02, 0.92)).add(backlitTint);
  })();

  mat.opacityNode = texture(frondTex, uv()).a;

  // GPU vertex wind-sway: trunk attachment stays steady while frond tips flex organically in the breeze
  mat.positionNode = Fn(() => {
    const pos = positionLocal;
    const tipDist = length(pos.xz.sub(uCrownCenter));
    const flex = smoothstep(0.22, 3.1, tipDist);
    const phase = modelPosition.x.mul(0.18).add(modelPosition.z.mul(0.11));

    const wave1 = sin(time.mul(1.8).add(phase)).mul(0.68);
    const wave2 = sin(time.mul(3.25).add(phase.mul(1.85)).add(pos.x.mul(0.85))).mul(0.32);
    const gust = wave1.add(wave2);
    const flutter = cos(time.mul(4.8).add(pos.z.mul(1.35)).add(phase)).mul(0.045);

    const swayX = gust.mul(0.15).mul(flex);
    const swayY = gust.mul(-0.07).add(flutter).mul(flex);
    const swayZ = cos(time.mul(1.5).add(phase.mul(0.85))).mul(0.10).mul(flex);
    return pos.add(vec3(swayX, swayY, swayZ));
  })();

  return mat;
}

/**
 * Custom TSL Torrey Pine Foliage Material with gentle coastal canopy breeze shimmer.
 */
function createPineFoliageMaterial(sunDirVec) {
  const uSunDir = uniform(sunDirVec.clone().normalize());
  const mat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.80,
    metalness: 0.0,
  });

  mat.colorNode = Fn(() => {
    const rp = positionLocal;
    const n = mx_fractal_noise_float(vec3(rp.x.mul(0.55), rp.y.mul(0.55), rp.z.mul(0.55)), 3, 2.0, 0.5);
    const deepPine = color('#2a3f22');
    const sunlitPine = color('#4e6836');
    const sunHit = clamp(dot(normalWorld, uSunDir).mul(0.5).add(0.5), 0.0, 1.0);
    return mix(deepPine, sunlitPine, clamp(n.mul(0.5).add(0.35).add(sunHit.mul(0.35)), 0.0, 1.0));
  })();

  mat.positionNode = Fn(() => {
    const pos = positionLocal;
    const heightFlex = smoothstep(0.6, 5.5, pos.y);
    const phase = modelPosition.x.mul(0.14).add(modelPosition.z.mul(0.09));
    const sway = sin(time.mul(1.45).add(phase)).mul(0.065).mul(heightFlex);
    const swayZ = cos(time.mul(1.25).add(phase)).mul(0.045).mul(heightFlex);
    return pos.add(vec3(sway, float(0.0), swayZ));
  })();

  return mat;
}

/**
 * Sample exact terraced Torrey Pines sandstone bluff height at local cliff coords (lx, lz).
 * Periodic across periodLength (SEGMENT_LENGTH) so adjacent segments join seamlessly, while
 * interiorMask injects unique sculpted ridges & gullies inside each segment.
 */
function sampleCliffHeight(lx, lz, periodLength, seedOffset) {
  const u = clamp01((CLIFF_WIDTH * 0.5 - lx) / CLIFF_WIDTH);
  const theta = (lz / periodLength) * Math.PI * 2;
  const zNorm = clamp01((lz + periodLength * 0.5) / periodLength);
  const interiorMask = Math.sin(zNorm * Math.PI);

  const ridgeWave =
    Math.sin(theta * 2.0) * 0.52 +
    Math.cos(theta * 3.0 + 0.65) * 0.38 +
    interiorMask * Math.sin(theta * 2.0 + seedOffset) * 0.82;

  // Sharp vertical rainwater erosion gullies & rocky flutes
  const gullyFlute =
    Math.abs(Math.sin(theta * 9.0 + lx * 0.16)) * 0.92 +
    Math.abs(Math.cos(theta * 15.0 - lx * 0.25 + seedOffset * 0.45 * interiorMask)) * 0.46;

  // Stepped horizontal sedimentary strata terraces
  const strataBench = Math.sin(u * Math.PI * 7.0) * 0.42;

  const crag =
    Math.sin(theta * 5.0 + lx * 0.24) * 0.62 +
    Math.cos(theta * 7.0 - lx * 0.18 + seedOffset * interiorMask) * 0.54;

  const talusApron = smoothstep01(0.0, 0.065, u) * 2.9;
  const lowerCliff = smoothstep01(0.055, 0.24, u) * (6.9 + 1.85 * ridgeWave + 1.25 * gullyFlute + strataBench);
  const midTerrace = smoothstep01(0.24, 0.47, u) * (4.5 + 1.55 * crag + 0.62 * gullyFlute);
  const upperEscarpment = smoothstep01(0.45, 0.82, u) * (5.6 + 2.35 * ridgeWave + 1.45 * crag);
  const crownCap = smoothstep01(0.78, 1.0, u) * (1.85 + 1.15 * Math.cos(theta + 0.85));

  const height = talusApron + lowerCliff + midTerrace + upperEscarpment + crownCap;
  return u < 0.016 ? -0.75 : height - 0.55;
}

/**
 * Build a high-resolution sculpted Torrey Pines sandstone bluff mesh for one segment.
 */
function buildCliffGeometry(periodLength, seedOffset = 0) {
  const segX = 52;
  const segZ = 64;
  const overlapLen = periodLength + 8; // 4m seamless overlap at each end prevents curve cracks
  const geo = new THREE.PlaneGeometry(CLIFF_WIDTH, overlapLen, segX, segZ);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i); // -31..+31
    const lz = pos.getZ(i); // -(len/2)..+(len/2)
    pos.setY(i, sampleCliffHeight(lx, lz, periodLength, seedOffset));
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Build continuous curved sandstone cliff-base earth/rock berm hugging roadCurveX(z)
 * directly behind the left concrete jersey barrier (x = -9.4 out to -26.0, rising from
 * y = -0.5 to y = 3.2m) so ZERO pixels of sky/void can ever peek beneath the bluff!
 */
function buildContinuousCliffBerm(bermMat) {
  const bermStart = -9.4;
  const bermEnd = -26.0;
  const bermWidth = bermStart - bermEnd; // 16.6m
  const geo = new THREE.PlaneGeometry(bermWidth, ROAD_LEN, 14, 140);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i); // -8.3..+8.3
    const z = pos.getZ(i) - ROAD_Z_SHIFT;
    // t = 0 right behind left jersey barrier (-9.4), t = 1 tucked deep under cliff base (-26.0)
    const t = clamp01((bermWidth * 0.5 - lx) / bermWidth);
    const x = bermStart - t * bermWidth + roadCurveX(z);

    // Smooth roadside rocky earth shoulder rising cleanly into rugged sandstone talus
    const shoulder = smoothstep01(0.0, 0.16, t) * 0.72;
    const talus = smoothstep01(0.14, 0.96, t) * 2.98;
    const rockUndulation =
      (Math.sin(z * 0.13 + t * 4.5) * 0.16 + Math.cos(z * 0.29 - t * 6.0) * 0.09) *
      smoothstep01(0.18, 0.65, t);
    const y = -0.5 + shoulder + talus + rockUndulation;

    pos.setX(i, x);
    pos.setY(i, y);
    pos.setZ(i, z);
  }
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, bermMat);
  mesh.name = 'ContinuousSandstoneBerm';
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  return mesh;
}

/**
 * Build one sleek architectural overhead highway gantry (with real shadow casting).
 */
function buildGantry(exitData, steelMat) {
  const group = new THREE.Group();
  group.name = `Gantry_${exitData.id}`;
  group.userData = { exit: exitData };

  const spanHalf = 9.4;
  const height = 7.6;

  // Left and right twin tubular steel support columns
  const colGeo = new THREE.CylinderGeometry(0.16, 0.20, height, 12);
  for (const sx of [-spanHalf, spanHalf]) {
    for (const sz of [-0.28, 0.28]) {
      const col = new THREE.Mesh(colGeo, steelMat);
      col.position.set(sx, height * 0.5 - 0.5, sz);
      col.castShadow = true;
      col.receiveShadow = true;
      group.add(col);
    }
    // Concrete footing plinth
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.9, 1.1), steelMat);
    base.position.set(sx, 0.1, 0);
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);
  }

  // Twin sleek horizontal steel truss beams across the highway
  const beamGeo = new THREE.CylinderGeometry(0.11, 0.11, spanHalf * 2 + 0.5, 10);
  beamGeo.rotateZ(Math.PI / 2);
  for (const by of [height - 0.55, height - 1.55]) {
    const beam = new THREE.Mesh(beamGeo, steelMat);
    beam.position.set(0, by, 0);
    beam.castShadow = true;
    beam.receiveShadow = true;
    group.add(beam);
  }

  // Subtle vertical truss struts along left/right open spans
  const strutGeo = new THREE.CylinderGeometry(0.045, 0.045, 1.0, 6);
  for (const sx of [-7.8, -6.2, 6.2, 7.8]) {
    const strut = new THREE.Mesh(strutGeo, steelMat);
    strut.position.set(sx, height - 1.05, 0);
    strut.castShadow = true;
    group.add(strut);
  }

  // Hero dark architectural sign panel centered directly over the road
  const signW = 9.6;
  const signH = 1.62;
  const signTex = createGantrySignTexture(exitData.fullLabel);
  const signFrontMat = new THREE.MeshBasicMaterial({ map: signTex, fog: true });
  const signBox = new THREE.Mesh(
    new THREE.BoxGeometry(signW, signH, 0.18),
    [steelMat, steelMat, steelMat, steelMat, signFrontMat, steelMat]
  );
  signBox.position.set(0, height - 1.05, 0.08);
  signBox.castShadow = true;
  signBox.receiveShadow = true;
  signBox.userData = { exit: exitData };
  group.add(signBox);

  return group;
}

/**
 * Upgrade a loaded PalmTreeA/B template with ringed bark, dried golden skirt,
 * and feathery RGBA GPU wind-sway TSL crown material.
 */
function upgradePalmTemplate(palmTemplate, palmBarkTex, palmFrondTex, sunDirVec) {
  if (!palmTemplate) return;
  palmTemplate.position.set(0, 0, 0);

  const trunkMat = new THREE.MeshStandardMaterial({
    color: '#b09a7f',
    map: palmBarkTex,
    roughness: 0.92,
    metalness: 0.0,
  });
  const skirtMat = new THREE.MeshStandardMaterial({
    color: '#8a6d48',
    roughness: 0.95,
    metalness: 0.0,
  });

  palmTemplate.traverse((obj) => {
    if (!obj.isMesh) return;
    const n = obj.name || '';
    if (n.includes('Trunk')) {
      obj.material = trunkMat;
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else if (n.includes('Skirt')) {
      obj.material = skirtMat;
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else if (n.includes('Crown') || n.includes('Frond')) {
      let centerXZ = [0, 0];
      if (obj.geometry) {
        obj.geometry.computeBoundingBox();
        if (obj.geometry.boundingBox) {
          const c = new THREE.Vector3();
          obj.geometry.boundingBox.getCenter(c);
          centerXZ = [c.x, c.z];
        }
      }
      obj.material = createPalmCrownMaterial(palmFrondTex, sunDirVec, centerXZ);
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
}

/**
 * Upgrade CoastalPine (Torrey Pine) template with weathered bark & breeze-swaying pine needles.
 */
function upgradePineTemplate(pineTemplate, palmBarkTex, sunDirVec) {
  if (!pineTemplate) return;
  pineTemplate.position.set(0, 0, 0);

  const pineBarkMat = new THREE.MeshStandardMaterial({
    color: '#6e5744',
    map: palmBarkTex,
    roughness: 0.94,
    metalness: 0.0,
  });
  const pineFoliageMat = createPineFoliageMaterial(sunDirVec);

  pineTemplate.traverse((obj) => {
    if (!obj.isMesh) return;
    const n = obj.name || '';
    if (n.includes('Trunk')) {
      obj.material = pineBarkMat;
    } else if (n.includes('Foliage') || n.includes('Canopy') || n.includes('Needles')) {
      obj.material = pineFoliageMat;
    }
    obj.castShadow = true;
    obj.receiveShadow = true;
  });
}

/**
 * Upgrade CoastalBush, CoastalBoulder, and CoastalVillaA/B templates with crisp PBR shading.
 */
function upgradeStaticPropTemplates(props, sandstoneAlbedoTex, sandstoneNormalTex) {
  if (props.bush) {
    props.bush.position.set(0, 0, 0);
    const bushMat = new THREE.MeshStandardMaterial({
      color: '#485b33',
      roughness: 0.90,
      metalness: 0.0,
    });
    props.bush.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.material = bushMat;
      obj.castShadow = true;
      obj.receiveShadow = true;
    });
  }

  if (props.boulder) {
    props.boulder.position.set(0, 0, 0);
    const rockMat = new THREE.MeshStandardMaterial({
      color: '#b59d82',
      map: sandstoneAlbedoTex,
      normalMap: sandstoneNormalTex,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughness: 0.92,
      metalness: 0.02,
    });
    props.boulder.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.material = rockMat;
      obj.castShadow = true;
      obj.receiveShadow = true;
    });
  }

  const villaGlassMat = new THREE.MeshPhysicalMaterial({
    color: '#1b2633',
    emissive: new THREE.Color('#ffcf86'),
    emissiveIntensity: 0.65,
    roughness: 0.12,
    metalness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
  });

  for (const villa of [props.villaA, props.villaB]) {
    if (!villa) continue;
    villa.position.set(0, 0, 0);
    villa.traverse((obj) => {
      if (!obj.isMesh) return;
      const n = (obj.name || '').toLowerCase();
      const matName = (obj.material?.name || '').toLowerCase();
      if (n.includes('glass') || n.includes('window') || matName.includes('glass') || matName.includes('window')) {
        obj.material = villaGlassMat;
        obj.castShadow = false;
        obj.receiveShadow = true;
      } else {
        if (obj.material && obj.material.isMaterial) {
          obj.material.roughness = Math.max(obj.material.roughness ?? 0.82, 0.72);
        }
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
  }
}

/**
 * Clone and upgrade a futuristic EV traffic car with automotive clearcoat paint,
 * HDR crimson taillights (bloom > 0.96!), cool-white DRLs, radial contact shadow,
 * and true-axle spinning wheels.
 */
function createTrafficVehicle(template, cfg, sharedMaterials) {
  const car = template.clone(true);
  car.position.set(0, 0, 0);

  const bodyMat = new THREE.MeshPhysicalMaterial({
    color: cfg.color,
    metalness: cfg.metalness,
    roughness: cfg.roughness,
    clearcoat: cfg.clearcoat ?? 1.0,
    clearcoatRoughness: cfg.clearcoatRoughness ?? 0.08,
  });

  const wheels = [];
  let hasShadowMesh = false;

  car.traverse((obj) => {
    if (!obj.isMesh) return;
    const n = obj.name || '';

    if (n.includes('_Body') || n.toLowerCase().includes('body')) {
      obj.material = bodyMat;
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else if (n.includes('_Glass') || n.toLowerCase().includes('glass') || n.toLowerCase().includes('windshield')) {
      obj.material = sharedMaterials.carGlass;
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else if (n.includes('_TailLED') || n.toLowerCase().includes('tail')) {
      obj.material = sharedMaterials.tailLed;
      obj.castShadow = false;
      obj.receiveShadow = false;
    } else if (n.includes('_HeadLED') || n.toLowerCase().includes('head')) {
      obj.material = sharedMaterials.headLed;
      obj.castShadow = false;
      obj.receiveShadow = false;
    } else if (n.includes('_Shadow') || n.toLowerCase().includes('shadow')) {
      hasShadowMesh = true;
      obj.material = sharedMaterials.carShadow;
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.renderOrder = 1;
      if (obj.position.y < 0.025) obj.position.y = 0.025;
    } else if (n.includes('_Wheel') || n.toLowerCase().includes('wheel')) {
      // Preserve Blender's multi-material tire + metallic rim / Cybercab aero disc detail!
      if (!obj.material) obj.material = sharedMaterials.wheelMat;
      obj.castShadow = true;
      obj.receiveShadow = true;

      // Ensure each wheel pivots cleanly around its true tire axle center without wobble
      let wheelRadius = 0.36;
      if (obj.geometry) {
        obj.geometry = obj.geometry.clone();
        obj.geometry.computeBoundingBox();
        const bb = obj.geometry.boundingBox;
        if (bb) {
          const size = new THREE.Vector3();
          const center = new THREE.Vector3();
          bb.getSize(size);
          bb.getCenter(center);
          wheelRadius = Math.max(0.26, Math.max(size.y, size.z) * 0.5);
          if (center.length() > 0.12) {
            obj.geometry.translate(-center.x, -center.y, -center.z);
            obj.position.add(center);
          }
        }
      }
      wheels.push({ mesh: obj, radius: wheelRadius });
    } else if (n.includes('_Trim') || n.toLowerCase().includes('trim')) {
      obj.material = sharedMaterials.trimMat;
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });

  // Guarantee a soft grounded ambient-occlusion contact shadow even on fallback meshes
  if (!hasShadowMesh) {
    const shadowGeo = new THREE.PlaneGeometry(2.35, 4.95);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowQuad = new THREE.Mesh(shadowGeo, sharedMaterials.carShadow);
    shadowQuad.position.set(0, 0.025, 0);
    shadowQuad.renderOrder = 1;
    car.add(shadowQuad);
  }

  car.userData = {
    ...cfg,
    wheels,
  };
  return car;
}

/**
 * Build 2 multi-layered distant San Diego coastal headland & misty mountain range silhouettes
 * so the golden-hour horizon has genuine coastal aerial depth.
 */
function buildDistantCoastalRanges(root) {
  // Layer 1: Nearer Torrey Pines / La Jolla Coastal Point jutting gracefully into the Pacific
  const nearGeo = new THREE.PlaneGeometry(250, 220, 36, 28);
  nearGeo.rotateX(-Math.PI / 2);
  const nPos = nearGeo.attributes.position;
  for (let i = 0; i < nPos.count; i++) {
    const hx = nPos.getX(i); // -125..+125
    const hz = nPos.getZ(i); // -110..+110
    const nx = clamp01((hx + 125) / 250); // 0 inland left -> 1 ocean point right
    const nz = clamp01((hz + 110) / 220);
    const envelopeZ = Math.pow(Math.sin(nz * Math.PI), 0.78);
    const headlandProfile = Math.pow(1.0 - nx, 1.25);
    const promontory =
      Math.sin(nx * 9.5 + hz * 0.032) * 3.8 +
      Math.cos(hz * 0.065 - hx * 0.04) * 2.6 +
      Math.abs(Math.sin(hx * 0.08 + hz * 0.05)) * 2.2;
    const h = envelopeZ * headlandProfile * (34.0 + promontory) - 2.6;
    nPos.setY(i, Math.max(-4.5, h));
  }
  nearGeo.computeVertexNormals();

  const nearMat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.96,
    metalness: 0.0,
  });
  nearMat.colorNode = Fn(() => {
    const h = clamp(positionLocal.y.div(32.0), 0.0, 1.0);
    const hazeNoise = mx_noise_float(vec3(positionLocal.x.mul(0.035), positionLocal.y.mul(0.08), positionLocal.z.mul(0.035)));
    const bluffBase = color('#a89a84');
    const coastalSage = color('#7f8a7d');
    const sunlitMist = color('#c4bba8');
    let col = mix(bluffBase, coastalSage, smoothstep(0.12, 0.58, h.add(hazeNoise.mul(0.18))));
    col = mix(col, sunlitMist, smoothstep(0.52, 1.0, h).mul(0.45));
    return col;
  })();

  const nearHeadland = new THREE.Mesh(nearGeo, nearMat);
  nearHeadland.name = 'LaJollaHeadlandNear';
  nearHeadland.position.set(-28, -1.8, -355);
  root.add(nearHeadland);

  // Layer 2: Farther Misty San Diego Coastal Mountain Range dissolving into warm horizon haze
  const farGeo = new THREE.PlaneGeometry(540, 260, 48, 22);
  farGeo.rotateX(-Math.PI / 2);
  const fPos = farGeo.attributes.position;
  for (let i = 0; i < fPos.count; i++) {
    const hx = fPos.getX(i); // -270..+270
    const hz = fPos.getZ(i); // -130..+130
    const nx = clamp01((hx + 270) / 540);
    const nz = clamp01((hz + 130) / 260);
    const envZ = Math.pow(Math.sin(nz * Math.PI), 0.72);
    const coastalDrop = smoothstep01(0.96, 0.42, nx);
    const peaks =
      Math.sin(nx * Math.PI * 3.8 + 0.4) * 16.0 +
      Math.cos(nx * Math.PI * 8.2 - 0.8) * 8.5 +
      Math.sin(nx * Math.PI * 15.0 + hz * 0.02) * 3.5;
    const h = envZ * coastalDrop * (52.0 + peaks) - 4.0;
    fPos.setY(i, Math.max(-6.0, h));
  }
  farGeo.computeVertexNormals();

  const farMat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.98,
    metalness: 0.0,
  });
  farMat.colorNode = Fn(() => {
    const h = clamp(positionLocal.y.div(72.0), 0.0, 1.0);
    const mistyBlue = color('#98a6b2');
    const goldenHaze = color('#d2c5b0');
    return mix(goldenHaze, mistyBlue, smoothstep(0.08, 0.88, h));
  })();

  const farRange = new THREE.Mesh(farGeo, farMat);
  farRange.name = 'CoastalMountainRangeFar';
  farRange.position.set(-72, -3.2, -525);
  root.add(farRange);
}

/**
 * Create the complete looping San Diego Golden Coast highway corridor,
 * Torrey Pines sandstone cliffs, lush coastal vegetation, hillside villas,
 * and multi-model futuristic EV highway traffic.
 */
export async function createHighwayWorld(biome, uTravelZ) {
  const root = new THREE.Group();
  root.name = 'GoldenCoastWorld';

  const sunDirVec = new THREE.Vector3(...biome.sky.sunDir).normalize();
  const texLoader = new THREE.TextureLoader();
  const gltfLoader = new GLTFLoader();

  // Load high-craft sandstone/palm textures and Blender prop pack in parallel with graceful fallbacks
  const [
    sandstoneAlbedoTex,
    sandstoneNormalTex,
    palmBarkTex,
    palmFrondTex,
    propsGltf,
  ] = await Promise.all([
    loadTextureSafe(texLoader, '/assets/textures/sandstone-albedo.png', {
      srgb: true,
      repeat: true,
      anisotropy: 8,
      fallbackFn: createFallbackSandstoneAlbedo,
    }),
    loadTextureSafe(texLoader, '/assets/textures/sandstone-normal.png', {
      srgb: false,
      repeat: true,
      anisotropy: 8,
      fallbackFn: createFallbackSandstoneNormal,
    }),
    loadTextureSafe(texLoader, '/assets/textures/palm-bark.png', {
      srgb: true,
      repeat: true,
      anisotropy: 8,
      fallbackFn: createFallbackPalmBark,
    }),
    loadTextureSafe(texLoader, '/assets/textures/palm-frond-rgba.png', {
      srgb: true,
      repeat: false,
      anisotropy: 8,
      fallbackFn: createFallbackPalmFrond,
    }),
    gltfLoader.loadAsync('/models/golden-coast-props.glb').catch((err) => {
      console.warn('Could not load /models/golden-coast-props.glb, using procedural fallbacks:', err);
      return null;
    }),
  ]);

  const { mat: asphaltMat, uniforms: asphaltUniforms } = createAsphaltMaterial(biome, uTravelZ);

  const cliffMat = createSandstoneCliffMaterial({
    albedoTex: sandstoneAlbedoTex,
    normalTex: sandstoneNormalTex,
    scrollZ: null,
    tileX: 5.5,
    tileZ: 8.5,
  });

  const bermMat = createSandstoneCliffMaterial({
    albedoTex: sandstoneAlbedoTex,
    normalTex: sandstoneNormalTex,
    scrollZ: uTravelZ,
    tileX: 1.5,
    tileZ: 45.0,
    scrollTileMeters: ROAD_LEN / 45.0,
  });

  const concreteMat = new THREE.MeshStandardMaterial({
    color: '#c9c4ba',
    roughness: 0.9,
    metalness: 0.02,
  });
  const guardrailMat = new THREE.MeshStandardMaterial({
    color: '#9ca2a8',
    roughness: 0.42,
    metalness: 0.72,
  });
  const postMat = new THREE.MeshStandardMaterial({
    color: '#635648',
    roughness: 0.88,
    metalness: 0.05,
  });
  const sandMat = new THREE.MeshStandardMaterial({
    color: '#d8c39f',
    roughness: 0.95,
    metalness: 0.0,
  });
  const fallbackRockMat = new THREE.MeshStandardMaterial({
    color: '#988672',
    map: sandstoneAlbedoTex,
    normalMap: sandstoneNormalTex,
    roughness: 0.92,
    metalness: 0.02,
  });
  const gantrySteelMat = new THREE.MeshStandardMaterial({
    color: '#7f878f',
    roughness: 0.42,
    metalness: 0.68,
  });

  // 1. Continuous curved highway ribbon (stationary in world, UV scrolls via uTravelZ, receives crisp shadows!)
  const roadWidth = 17.6;
  const roadGeo = new THREE.PlaneGeometry(roadWidth, ROAD_LEN, 12, 120);
  roadGeo.rotateX(-Math.PI / 2);
  const rPos = roadGeo.attributes.position;
  for (let i = 0; i < rPos.count; i++) {
    const z = rPos.getZ(i) - ROAD_Z_SHIFT;
    rPos.setZ(i, z);
    rPos.setX(i, rPos.getX(i) + roadCurveX(z));
  }
  roadGeo.computeVertexNormals();
  const roadMesh = new THREE.Mesh(roadGeo, asphaltMat);
  roadMesh.name = 'CoastalHighwayAsphalt';
  roadMesh.position.y = 0;
  roadMesh.receiveShadow = true;
  root.add(roadMesh);

  // 2. Continuous curved barriers, guardrails, continuous cliff-base sandstone berm, and ocean embankment
  function buildCurvedStrip(offsetX, width, height, yCenter, mat, castShadow = true) {
    const g = new THREE.BoxGeometry(width, height, ROAD_LEN, 1, 1, 100);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i) - ROAD_Z_SHIFT;
      p.setZ(i, z);
      p.setX(i, p.getX(i) + offsetX + roadCurveX(z));
    }
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.position.y = yCenter;
    m.castShadow = castShadow;
    m.receiveShadow = true;
    return m;
  }

  // Left concrete jersey barrier + compact concrete gutter + brushed-steel shoulder guardrail
  root.add(buildCurvedStrip(-9.15, 0.55, 0.92, 0.46, concreteMat, true));
  root.add(buildCurvedStrip(-10.35, 2.0, 0.14, -0.05, concreteMat, false));
  root.add(buildCurvedStrip(-11.4, 0.16, 0.36, 0.72, guardrailMat, true));

  // Continuous curved sandstone cliff-base earth/rock berm (seals road-to-bluff gap completely!)
  root.add(buildContinuousCliffBerm(bermMat));

  // Right metallic ocean-edge W-beam guardrail
  root.add(buildCurvedStrip(9.15, 0.14, 0.34, 0.68, guardrailMat, true));

  // Right sandy coastal embankment sloping down to the Pacific surf
  const beachGeo = new THREE.PlaneGeometry(24, ROAD_LEN, 8, 90);
  beachGeo.rotateX(-Math.PI / 2);
  const bPos = beachGeo.attributes.position;
  for (let i = 0; i < bPos.count; i++) {
    const lx = bPos.getX(i); // -12..+12
    const z = bPos.getZ(i) - ROAD_Z_SHIFT;
    const t = (lx + 12) / 24; // 0 at road edge -> 1 into ocean
    bPos.setZ(i, z);
    bPos.setX(i, 9.0 + t * 24.0 + roadCurveX(z));
    bPos.setY(i, -0.15 - t * 3.8);
  }
  beachGeo.computeVertexNormals();
  const beachMesh = new THREE.Mesh(beachGeo, sandMat);
  beachMesh.name = 'CoastalSandyEmbankment';
  beachMesh.receiveShadow = true;
  root.add(beachMesh);

  // Curve-locked instanced guardrail posts (every 8m along BOTH sides, casting real shadows!)
  const POST_SPACING = 8;
  const POST_COUNT = Math.ceil(ROAD_LEN / POST_SPACING);
  const postGeo = new THREE.BoxGeometry(0.14, 0.92, 0.14);
  const rightPostsMesh = new THREE.InstancedMesh(postGeo, postMat, POST_COUNT);
  const leftPostsMesh = new THREE.InstancedMesh(postGeo, postMat, POST_COUNT);
  rightPostsMesh.castShadow = true;
  rightPostsMesh.receiveShadow = true;
  leftPostsMesh.castShadow = true;
  leftPostsMesh.receiveShadow = true;
  rightPostsMesh.frustumCulled = false;
  leftPostsMesh.frustumCulled = false;
  root.add(rightPostsMesh);
  root.add(leftPostsMesh);

  const postDummy = new THREE.Object3D();
  function updateGuardrailPosts(travelDist) {
    const scrollMod = ((travelDist % POST_SPACING) + POST_SPACING) % POST_SPACING;
    for (let i = 0; i < POST_COUNT; i++) {
      const z = -ROAD_Z_SHIFT - ROAD_LEN * 0.5 + i * POST_SPACING + scrollMod;
      const cx = roadCurveX(z);
      const dx = roadCurveX(z - 2) - roadCurveX(z + 2);
      const yaw = Math.atan2(-dx, 4);

      postDummy.position.set(9.28 + cx, 0.42, z);
      postDummy.rotation.set(0, yaw, 0);
      postDummy.updateMatrix();
      rightPostsMesh.setMatrixAt(i, postDummy.matrix);

      postDummy.position.set(-11.55 + cx, 0.44, z);
      postDummy.updateMatrix();
      leftPostsMesh.setMatrixAt(i, postDummy.matrix);
    }
    rightPostsMesh.instanceMatrix.needsUpdate = true;
    leftPostsMesh.instanceMatrix.needsUpdate = true;
  }
  updateGuardrailPosts(0);

  // 3. Extract and upgrade all Blender Golden Coast props according to locked asset contract
  const propScene = propsGltf?.scene || null;
  const props = {
    palmA: propScene?.getObjectByName('PalmTreeA') || null,
    palmB: propScene?.getObjectByName('PalmTreeB') || null,
    pine: propScene?.getObjectByName('CoastalPine') || null,
    bush: propScene?.getObjectByName('CoastalBush') || null,
    boulder: propScene?.getObjectByName('CoastalBoulder') || null,
    villaA: propScene?.getObjectByName('CoastalVillaA') || null,
    villaB: propScene?.getObjectByName('CoastalVillaB') || null,
    cybercab: propScene?.getObjectByName('TrafficCybercab') || propScene?.getObjectByName('TrafficCar') || null,
    sedan: propScene?.getObjectByName('TrafficSedan') || propScene?.getObjectByName('TrafficCar') || null,
    cyberSUV: propScene?.getObjectByName('TrafficCyberSUV') || propScene?.getObjectByName('TrafficCar') || null,
  };

  upgradePalmTemplate(props.palmA, palmBarkTex, palmFrondTex, sunDirVec);
  upgradePalmTemplate(props.palmB, palmBarkTex, palmFrondTex, sunDirVec);
  upgradePineTemplate(props.pine, palmBarkTex, sunDirVec);
  upgradeStaticPropTemplates(props, sandstoneAlbedoTex, sandstoneNormalTex);

  // Fallback sculpted rock geometry only if CoastalBoulder isn't in GLB yet
  const fallbackBoulderGeo = new THREE.DodecahedronGeometry(1.0, 1);

  // 4. Streaming 90m x 6 scenic segments (Torrey Pines bluffs, palm clusters, pines, chaparral, boulders, villas)
  const segments = [];

  for (let s = 0; s < NUM_SEGMENTS; s++) {
    const segGroup = new THREE.Group();
    segGroup.name = `CoastalSegment_${s}`;
    const baseZ = 35 - s * SEGMENT_LENGTH;
    const seedOffset = s * 1.73;
    segGroup.userData = { baseZ, zOffset: baseZ };

    // Dramatic high-res Torrey Pines terraced sandstone bluff
    const cliffMesh = new THREE.Mesh(buildCliffGeometry(SEGMENT_LENGTH, seedOffset), cliffMat);
    cliffMesh.name = `TorreyPinesCliff_${s}`;
    cliffMesh.position.set(CLIFF_CENTER_X, 0, 0);
    cliffMesh.receiveShadow = true;
    cliffMesh.castShadow = true;
    segGroup.add(cliffMesh);

    const groundAt = (px, pz) => sampleCliffHeight(px - CLIFF_CENTER_X, pz, SEGMENT_LENGTH, seedOffset);

    // 4a. 7–8 varied California Fan Palms clustered organically in groups of 2–3 along lower/mid/upper bluff ledges
    if (props.palmA || props.palmB) {
      const palmClusters = [
        // Lower-bluff foreground cluster near start of segment
        { x: -16.8, z: -36, scale: 1.06, rot: 0.35, lean: 0.04, type: 'A' },
        { x: -20.4, z: -31, scale: 1.24, rot: 2.15, lean: -0.03, type: 'B' },
        // Mid-ledge iconic San Diego trio
        { x: -18.2, z: -10, scale: 1.12, rot: 1.25, lean: 0.05, type: 'B' },
        { x: -23.0, z: -5, scale: 0.94, rot: 3.40, lean: -0.04, type: 'A' },
        { x: -28.5, z: -14, scale: 1.28, rot: 4.90, lean: 0.03, type: 'B' },
        // Upper terrace & far-end scenic pair
        { x: -17.5, z: 18, scale: 1.02, rot: 0.85, lean: 0.04, type: 'A' },
        { x: -22.2, z: 24, scale: 1.18, rot: 2.85, lean: -0.05, type: 'B' },
        { x: -31.0, z: 34, scale: 1.10, rot: 4.10, lean: 0.02, type: 'A' },
      ];
      const count = s % 2 === 0 ? 8 : 7;
      for (let i = 0; i < count; i++) {
        const p = palmClusters[i];
        const jx = (seededRand(s * 31 + i * 7) - 0.5) * 2.2;
        const jz = (seededRand(s * 19 + i * 13) - 0.5) * 4.5;
        const px = p.x + jx;
        const pz = THREE.MathUtils.clamp(p.z + jz, -41, 41);
        const tmpl = (p.type === 'A' ? props.palmA : props.palmB) || props.palmA || props.palmB;
        const clone = tmpl.clone(true);
        const gy = groundAt(px, pz);
        clone.position.set(px, gy - 0.9, pz); // Firm root burial: zero floating!
        clone.rotation.set(p.lean, p.rot + s * 0.75, p.lean * 0.6);
        clone.scale.setScalar(p.scale * (0.94 + seededRand(s * 43 + i) * 0.14));
        segGroup.add(clone);
      }
    }

    // 4b. 3–4 sculpted Torrey Pines (CoastalPine) framing the upper sandstone ridges
    if (props.pine) {
      const pineSpots = [
        { x: -35.5, z: -32, scale: 1.15 },
        { x: -43.0, z: -6, scale: 1.32 },
        { x: -37.5, z: 16, scale: 1.08 },
        { x: -48.5, z: 33, scale: 1.24 },
      ];
      const pineCount = s % 2 === 0 ? 4 : 3;
      for (let i = 0; i < pineCount; i++) {
        const spot = pineSpots[i];
        const px = spot.x + (seededRand(s * 53 + i * 11) - 0.5) * 4.0;
        const pz = THREE.MathUtils.clamp(spot.z + (seededRand(s * 61 + i * 5) - 0.5) * 5.0, -40, 40);
        const clone = props.pine.clone(true);
        const gy = groundAt(px, pz);
        clone.position.set(px, gy - 0.9, pz);
        clone.rotation.y = seededRand(s * 71 + i * 17) * Math.PI * 2;
        clone.scale.setScalar(spot.scale * (0.92 + seededRand(s * 29 + i) * 0.18));
        segGroup.add(clone);
      }
    }

    // 4c. 10–12 CoastalBush chaparral clusters tucked along cliff base, rock benches, and upper slopes
    if (props.bush) {
      const bushCount = 11;
      for (let i = 0; i < bushCount; i++) {
        const r1 = seededRand(s * 97 + i * 13);
        const r2 = seededRand(s * 83 + i * 29);
        const r3 = seededRand(s * 41 + i * 19);
        // Distribute naturally across cliff base (-14..-20), mid ledges (-22..-34), and upper terraces (-36..-48)
        const band = i % 3;
        const px = band === 0 ? -13.8 - r1 * 6.5 : band === 1 ? -22.5 - r1 * 11.5 : -36.0 - r1 * 12.0;
        const pz = -40 + (i / bushCount) * 80 + (r2 - 0.5) * 7.0;
        const clone = props.bush.clone(true);
        const gy = groundAt(px, pz);
        clone.position.set(px, gy - 0.55, pz);
        clone.rotation.y = r3 * Math.PI * 2;
        const sc = 0.8 + r2 * 0.72;
        clone.scale.set(sc * 1.18, sc * 0.88, sc * 1.12);
        segGroup.add(clone);
      }
    }

    // 4d. 14 Craggy CoastalBoulders along BOTH the ocean embankment (right) AND sandstone bluff base (left)
    const spawnBoulder = (x, y, z, scaleVec, rotVec) => {
      const rock = props.boulder
        ? props.boulder.clone(true)
        : new THREE.Mesh(fallbackBoulderGeo, fallbackRockMat);
      rock.position.set(x, y, z);
      rock.scale.copy(scaleVec);
      rock.rotation.copy(rotVec);
      if (!props.boulder) {
        rock.castShadow = true;
        rock.receiveShadow = true;
      }
      segGroup.add(rock);
    };

    // 8 rocky boulders along right ocean beach embankment
    for (let r = 0; r < 8; r++) {
      const r1 = seededRand(s * 113 + r * 17);
      const r2 = seededRand(s * 127 + r * 23);
      const rz = -41 + r * 10.8 + (r1 - 0.5) * 4.5;
      const rx = 10.6 + (r % 3) * 1.85 + r2 * 1.4;
      const beachT = clamp01((rx - 9.0) / 24.0);
      const beachY = -0.15 - beachT * 3.8;
      const sc = 0.65 + r1 * 0.92;
      spawnBoulder(
        rx,
        beachY - 0.25,
        rz,
        new THREE.Vector3(sc * 1.32, sc * 0.74, sc * 1.12),
        new THREE.Vector3(r * 0.4, r2 * Math.PI * 2, r1 * 0.35)
      );
    }

    // 6 sandstone boulders nestled along the left cliff base & talus ledges
    for (let r = 0; r < 6; r++) {
      const r1 = seededRand(s * 139 + r * 31);
      const r2 = seededRand(s * 149 + r * 11);
      const rz = -38 + r * 14.5 + (r1 - 0.5) * 5.5;
      const rx = -12.6 - r2 * 7.2;
      const gy = groundAt(rx, rz);
      const sc = 0.72 + r1 * 0.85;
      spawnBoulder(
        rx,
        gy - 0.45,
        rz,
        new THREE.Vector3(sc * 1.25, sc * 0.82, sc * 1.18),
        new THREE.Vector3(r2 * 0.3, r1 * Math.PI * 2, r * 0.25)
      );
    }

    // 4e. 1–2 sunlit modern Coastal Villas perched high on the bluff crest facing the ocean & highway
    if (props.villaA || props.villaB) {
      const villaSlots =
        s % 2 === 0
          ? [
              { x: -45.5, z: -18, rotY: Math.PI * 0.28, scale: 1.08, type: 'A' },
              { x: -50.5, z: 24, rotY: Math.PI * 0.34, scale: 1.02, type: 'B' },
            ]
          : [{ x: -47.5, z: 4, rotY: Math.PI * 0.30, scale: 1.12, type: s % 3 === 0 ? 'A' : 'B' }];

      for (const v of villaSlots) {
        const tmpl = (v.type === 'A' ? props.villaA : props.villaB) || props.villaA || props.villaB;
        if (!tmpl) continue;
        const clone = tmpl.clone(true);
        const gy = groundAt(v.x, v.z);
        clone.position.set(v.x, gy - 1.35, v.z); // Solid terrace foundation embedded into bluff crest
        clone.rotation.y = v.rotY;
        clone.scale.setScalar(v.scale);
        segGroup.add(clone);
      }
    }

    // Initial curve placement
    segGroup.position.set(roadCurveX(baseZ), 0, baseZ);
    const initDx = roadCurveX(baseZ - 18) - roadCurveX(baseZ + 18);
    segGroup.rotation.y = Math.atan2(-initDx, 36);

    root.add(segGroup);
    segments.push(segGroup);
  }

  // 5. Two-layer distant San Diego coastal headland & misty coastal mountain range silhouettes
  buildDistantCoastalRanges(root);

  // 6. Hero Overhead Highway Gantries (EXIT 01 · SUNLAND framed cleanly at launch!)
  const gantryLoop = 380;
  const gantries = EXITS.map((exitData, idx) => {
    const mesh = buildGantry(exitData, gantrySteelMat);
    const initialZ = idx === 0 ? -68 : -68 - gantryLoop * 0.5;
    mesh.userData.loopZ = initialZ;
    mesh.position.set(roadCurveX(initialZ), 0, initialZ);
    const dx = roadCurveX(initialZ - 4) - roadCurveX(initialZ + 4);
    mesh.rotation.y = Math.atan2(-dx, 8);
    root.add(mesh);
    return mesh;
  });

  // 7. Realistic Multi-Model Futuristic EV Highway Traffic (6 varied EVs across all 3 lanes!)
  const carShadowTex = createCarContactShadowTexture();
  const sharedCarMaterials = {
    carGlass: new THREE.MeshPhysicalMaterial({
      color: '#0b1018',
      roughness: 0.06,
      metalness: 0.25,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
    }),
    // HDR glowing crimson LED taillight bar (strong bloom pop even in bright coastal sunlight!)
    tailLed: new THREE.MeshStandardMaterial({
      color: '#ff2812',
      emissive: new THREE.Color('#ff1406'),
      emissiveIntensity: 5.2,
      roughness: 0.12,
      metalness: 0.0,
    }),
    headLed: new THREE.MeshStandardMaterial({
      color: '#f0f8ff',
      emissive: new THREE.Color('#e8f4ff'),
      emissiveIntensity: 2.2,
      roughness: 0.14,
      metalness: 0.0,
    }),
    trimMat: new THREE.MeshStandardMaterial({
      color: '#1e2228',
      roughness: 0.48,
      metalness: 0.35,
    }),
    wheelMat: new THREE.MeshStandardMaterial({
      color: '#20242a',
      roughness: 0.56,
      metalness: 0.38,
    }),
    carShadow: new THREE.MeshBasicMaterial({
      map: carShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  };

  const trafficCars = [];
  const trafficConfigs = [
    {
      template: props.cybercab,
      laneId: 'right',
      laneX: 4.85,
      z: -48,
      speedFactor: 0.82,
      color: '#c9b388', // Matte-satin Tesla Champagne Gold Cybercab
      metalness: 0.76,
      roughness: 0.28,
      clearcoat: 0.85,
      clearcoatRoughness: 0.14,
    },
    {
      template: props.sedan,
      laneId: 'left',
      laneX: -4.85,
      z: -76,
      speedFactor: 0.76,
      color: '#e8eaee', // Pearl White EV Sedan
      metalness: 0.22,
      roughness: 0.16,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
    },
    {
      template: props.cyberSUV,
      laneId: 'center',
      laneX: 0.0,
      z: -116,
      speedFactor: 0.99,
      isCenterLead: true, // Adaptive FSD lead vehicle in our center lane (never collides!)
      color: '#9fa5ab', // Brushed Stainless CyberSUV
      metalness: 0.88,
      roughness: 0.24,
      clearcoat: 0.48,
      clearcoatRoughness: 0.16,
    },
    {
      template: props.sedan,
      laneId: 'right',
      laneX: 4.95,
      z: -156,
      speedFactor: 0.87,
      color: '#243d5c', // Deep Ocean Metallic EV Sedan
      metalness: 0.72,
      roughness: 0.16,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
    },
    {
      template: props.cyberSUV,
      laneId: 'left',
      laneX: -4.92,
      z: -208,
      speedFactor: 1.12, // Faster left-lane passer gliding smoothly down the coast
      color: '#2d3138', // Satin Stealth CyberSUV
      metalness: 0.48,
      roughness: 0.32,
      clearcoat: 0.72,
      clearcoatRoughness: 0.14,
    },
    {
      template: props.sedan,
      laneId: 'right',
      laneX: 4.82,
      z: -262,
      speedFactor: 0.79,
      color: '#4c535f', // Midnight Silver EV Sedan
      metalness: 0.78,
      roughness: 0.18,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
    },
  ];

  for (const cfg of trafficConfigs) {
    if (!cfg.template) continue;
    const car = createTrafficVehicle(cfg.template, cfg, sharedCarMaterials);
    const cz = cfg.z;
    car.position.set(cfg.laneX + roadCurveX(cz), 0.01, cz);
    // REAR taillight faces +Z, FRONT faces -Z: Math.atan2(-dx, 8) aligns -Z straight down the curve!
    const dx = roadCurveX(cz - 4) - roadCurveX(cz + 4);
    car.rotation.y = Math.atan2(-dx, 8);
    root.add(car);
    trafficCars.push(car);
  }

  let totalTravel = 0;

  /**
   * Ensure recycled traffic cars never overlap another car in the same lane.
   */
  function findSafeSpawnZ(laneId, desiredZ, selfCar, stepZ = -38) {
    let candidate = desiredZ;
    for (let tries = 0; tries < 6; tries++) {
      let conflict = false;
      for (const other of trafficCars) {
        if (other === selfCar || other.userData.laneId !== laneId) continue;
        if (Math.abs(other.userData.z - candidate) < 36) {
          conflict = true;
          break;
        }
      }
      if (!conflict) return candidate;
      candidate += stepZ;
    }
    return candidate;
  }

  /**
   * Per-frame highway streaming, guardrail post lockstep, gantry tracking & EV traffic update.
   */
  function update(dt, speed, elapsed) {
    totalTravel += speed * dt;

    // 1. Advance looping Torrey Pines cliff & vegetation segments smoothly along the road curve
    for (const seg of segments) {
      seg.userData.zOffset += speed * dt;
      if (seg.userData.zOffset > 65) {
        seg.userData.zOffset -= TOTAL_LOOP;
      }
      const z = seg.userData.zOffset;
      seg.position.set(roadCurveX(z), 0, z);
      const segDx = roadCurveX(z - 18) - roadCurveX(z + 18);
      seg.rotation.y = Math.atan2(-segDx, 36);
    }

    // 2. Keep all left/right guardrail posts 100% locked to the curved W-beam guardrails
    updateGuardrailPosts(totalTravel);

    // 3. Advance overhead highway gantries smoothly & track whichever exit is closest ahead
    let activeExit = EXITS[0];
    let nearestDist = Infinity;
    for (const g of gantries) {
      g.userData.loopZ += speed * dt;
      if (g.userData.loopZ > 18) {
        g.userData.loopZ -= gantryLoop;
      }
      const z = g.userData.loopZ;
      g.position.set(roadCurveX(z), 0, z);
      const dx = roadCurveX(z - 4) - roadCurveX(z + 4);
      g.rotation.y = Math.atan2(-dx, 8);

      if (z < -6 && -z < nearestDist) {
        nearestDist = -z;
        activeExit = g.userData.exit;
      }
    }

    // 4. Update multi-model highway traffic EVs with true-forward orientation & spinning wheels
    for (const car of trafficCars) {
      let carWorldSpeed = speed * car.userData.speedFactor;

      if (car.userData.isCenterLead) {
        // Gentle adaptive cruise control ahead in our center lane: glides subtly without ever colliding
        const targetZ = -108 + Math.sin(elapsed * 0.22) * 34;
        const prevZ = car.userData.z;
        car.userData.z += (targetZ - car.userData.z) * Math.min(1, dt * 0.55);
        car.userData.z = Math.min(-48, car.userData.z);
        const relVel = (car.userData.z - prevZ) / Math.max(dt, 0.001);
        carWorldSpeed = Math.max(6, speed - relVel);
      } else {
        car.userData.z += (speed - carWorldSpeed) * dt;
        if (car.userData.z > 16) {
          car.userData.z = findSafeSpawnZ(
            car.userData.laneId,
            -260 - Math.random() * 45,
            car,
            -38
          );
        } else if (car.userData.z < -315) {
          // Faster passing-lane EV recycles smoothly behind our camera so it overtakes naturally!
          car.userData.z = findSafeSpawnZ(
            car.userData.laneId,
            18 + Math.random() * 14,
            car,
            38
          );
        }
      }

      const cz = car.userData.z;
      car.position.set(car.userData.laneX + roadCurveX(cz), 0.01, cz);

      // Fixed heading alignment: -Z nose points down highway curve, +Z glowing crimson taillights face us!
      const dx = roadCurveX(cz - 4) - roadCurveX(cz + 4);
      car.rotation.y = Math.atan2(-dx, 8);

      // Physically synced wheel spin around local X axle
      for (const w of car.userData.wheels) {
        w.mesh.rotation.x -= (carWorldSpeed * dt) / w.radius;
      }
    }

    return {
      activeExit,
      nearestDist,
    };
  }

  /**
   * Jump the nearest gantry smoothly into hero framing (e.g. when selecting an Exit on the screen).
   */
  function focusExit(exitId) {
    const idx = EXITS.findIndex((e) => e.id === exitId);
    if (idx < 0) return;
    gantries.forEach((g, i) => {
      const targetZ = i === idx ? -68 : -68 - gantryLoop * 0.5;
      g.userData.loopZ = targetZ;
      g.position.set(roadCurveX(targetZ), 0, targetZ);
      const dx = roadCurveX(targetZ - 4) - roadCurveX(targetZ + 4);
      g.rotation.y = Math.atan2(-dx, 8);
    });
  }

  return {
    root,
    gantries,
    asphaltUniforms,
    update,
    focusExit,
  };
}
