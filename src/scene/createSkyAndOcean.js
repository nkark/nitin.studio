import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  cameraPosition,
  clamp,
  color,
  cos,
  dot,
  float,
  fract,
  length,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  mx_worley_noise_float,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  reflect,
  sin,
  smoothstep,
  time,
  transformNormalToView,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';

// Default California Golden Coast afternoon sun direction (right-front over the Pacific)
const DEFAULT_SUN_DIR = [0.62, 0.28, -0.73];

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstepJS(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mixJS(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Generate a crisp 1024x512 procedural equirectangular California Golden Coast
 * environment reflection map in exact Three.js spherical coordinates:
 * - Rich cobalt-to-golden-horizon sky gradient + painted sunlit coastal cloud bands
 * - Bright warm golden solar radiance hotspot aligned with biome.sky.sunDir ([0.62, 0.28, -0.73])
 * - Turquoise Pacific reflection strip + golden solar water shimmer along the right horizon (+X)
 * - Warm Torrey Pines sandstone bluff bounce on the left (-X)
 * - Clean dark coastal asphalt & underbody bounce below (-Y)
 *
 * Ensures brushed titanium Cybercab cabin trim, display bezel rims, guardrails,
 * and glossy EV traffic paint reflect crisp, believable California coastal scenery.
 */
export function createCoastalEnvTexture(biome = null) {
  const width = 1024;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(width, height);
  const data = img.data;

  // Normalized sun direction matching equirectUV(dir) in Three.js WebGPU
  const rawSun = biome?.sky?.sunDir ?? DEFAULT_SUN_DIR;
  const sunLen = Math.hypot(rawSun[0], rawSun[1], rawSun[2]) || 1;
  const sx = rawSun[0] / sunLen;
  const sy = rawSun[1] / sunLen;
  const sz = rawSun[2] / sunLen;
  const sunHorizLen = Math.hypot(sx, sz) || 1;
  const shx = sx / sunHorizLen;
  const shz = sz / sunHorizLen;

  // Precompute linear -> sRGB 8-bit LUT for fast, gamma-accurate synthesis
  const srgbLut = new Uint8Array(4096);
  for (let i = 0; i < 4096; i++) {
    const lin = i / 4095;
    const s = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
    srgbLut[i] = Math.round(clamp01(s) * 255);
  }

  // Precompute spherical latitude / longitude trig tables matching Three.js equirectUV:
  // u = atan2(z, x) / (2*PI) + 0.5, v = asin(y) / PI + 0.5, canvas y = (1 - v) * H
  const sinLat = new Float32Array(height);
  const cosLat = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    const v = 1 - (y + 0.5) / height;
    const lat = (v - 0.5) * Math.PI;
    sinLat[y] = Math.sin(lat);
    cosLat[y] = Math.cos(lat);
  }

  const cosLon = new Float32Array(width);
  const sinLon = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const u = (x + 0.5) / width;
    const lon = (u - 0.5) * Math.PI * 2;
    cosLon[x] = Math.cos(lon);
    sinLon[x] = Math.sin(lon);
  }

  // Linear RGB palette calibrated for ACESFilmic + scene.environmentIntensity (~0.88)
  const zenithR = 0.020, zenithG = 0.135, zenithB = 0.465;     // Deep California cobalt-cerulean
  const midR = 0.135, midG = 0.390, midB = 0.725;              // Crisp coastal azure
  const horR = 0.945, horG = 0.745, horB = 0.485;              // Warm golden-apricot horizon
  const horCoolR = 0.565, horCoolG = 0.685, horCoolB = 0.795;  // Cool coastal marine mist anti-solar

  const oceanShallowR = 0.020, oceanShallowG = 0.295, oceanShallowB = 0.360; // Vivid San Diego turquoise
  const oceanDeepR = 0.012, oceanDeepG = 0.095, oceanDeepB = 0.225;          // Deep Pacific sapphire
  const bluffLightR = 0.625, bluffLightG = 0.335, bluffLightB = 0.125;       // Sunlit Torrey Pines sandstone
  const bluffDarkR = 0.225, bluffDarkG = 0.122, bluffDarkB = 0.062;          // Eroded sandstone shadow
  const chaparralR = 0.105, chaparralG = 0.155, chaparralB = 0.062;          // Coastal sage crown
  const asphaltR = 0.044, asphaltG = 0.046, asphaltB = 0.052;                // Charcoal PCH asphalt
  const nadirR = 0.012, nadirG = 0.014, nadirB = 0.018;                      // Clean cabin/underbody shadow

  let ptr = 0;
  for (let y = 0; y < height; y++) {
    const dy = sinLat[y];
    const cl = cosLat[y];
    const upY = dy > 0 ? dy : 0;

    // Sky elevation curves (multiplication powers instead of Math.pow for ~15ms startup)
    const lowBlend = smoothstepJS(0.0, 0.24, upY);
    const highBlend = smoothstepJS(0.14, 0.72, upY);
    const invUp = 1 - upY;
    const invUp2 = invUp * invUp;
    const horizonAir = invUp2 * invUp;

    // Precompute cloud band projection denominator for upper hemisphere
    const skyInv = 1 / (upY + 0.20);
    const cumInv = 1 / (upY + 0.10);
    const cirrusFade = smoothstepJS(0.03, 0.18, upY) * smoothstepJS(0.95, 0.32, upY);
    const cumFade = smoothstepJS(0.015, 0.08, upY) * smoothstepJS(0.32, 0.12, upY);

    const belowHorizon = dy < 0.015 ? smoothstepJS(0.012, -0.022, dy) : 0;
    const downDepth = dy < 0 ? -dy : 0;
    const invDown = 1 - downDepth;
    const invDown2 = invDown * invDown;
    const oceanFresnel = invDown2 * invDown;
    const roadFresnel = invDown2 * invDown2 * 0.24;
    const nearshore = smoothstepJS(0.0, 0.22, downDepth);
    const oceanVertFade = smoothstepJS(0.58, 0.22, downDepth);
    const nadirFade = smoothstepJS(0.32, 0.82, downDepth);
    const sunGlintVert = smoothstepJS(0.42, 0.015, downDepth);
    const leftGroundVert = smoothstepJS(0.65, 0.12, downDepth);

    for (let x = 0; x < width; x++) {
      const dx = cl * cosLon[x];
      const dz = cl * sinLon[x];

      const rawDot = dx * sx + dy * sy + dz * sz;
      const sunDot = rawDot > 0 ? rawDot : 0;
      const s2 = sunDot * sunDot;
      const s4 = s2 * s2;
      const s5 = s4 * sunDot;
      const s16 = s4 * s4 * s4 * s4;
      const s32 = s16 * s16;
      const s256 = s32 * s32 * s32 * s32 * s32 * s32 * s32 * s32;

      const horizDot = clamp01((dx * shx + dz * shz) * 0.5 + 0.5);

      // 1. California Rayleigh + Mie sky base
      const hWeight = 0.40 + 0.60 * horizDot;
      const hR = mixJS(horCoolR, horR, hWeight);
      const hG = mixJS(horCoolG, horG, hWeight);
      const hB = mixJS(horCoolB, horB, hWeight);

      let r = mixJS(hR, midR, lowBlend);
      let g = mixJS(hG, midG, lowBlend);
      let b = mixJS(hB, midB, lowBlend);

      r = mixJS(r, zenithR, highBlend);
      g = mixJS(g, zenithG, highBlend);
      b = mixJS(b, zenithB, highBlend);

      // Forward-scattered golden Mie horizon glow + bright warm solar radiance hotspot
      const mieBroad = s5 * (0.28 + 0.34 * horizonAir);
      const mieMid = s32 * 0.62;
      const sunCore = s256 * 1.55 + smoothstepJS(0.9965, 0.9994, sunDot) * 2.4;
      const sunEnergy = mieBroad + mieMid + sunCore;

      r += sunEnergy * 1.08;
      g += sunEnergy * 0.84;
      b += sunEnergy * 0.48;

      // 2. Seamless painted sunlit California cloud bands in upper hemisphere
      if (dy > 0.005) {
        const px = dx * skyInv;
        const pz = dz * skyInv;

        // Swept high wispy cirrus streaks
        const cWave1 = Math.sin(px * 1.35 + pz * 0.55 + Math.cos(pz * 1.1) * 0.8);
        const cWave2 = Math.cos(px * 2.7 - pz * 1.45 + Math.sin(px * 1.9) * 0.7);
        const cWave3 = Math.sin(px * 5.2 + pz * 2.8);
        const cirrus = smoothstepJS(0.18, 0.82, cWave1 * 0.5 + cWave2 * 0.35 + cWave3 * 0.15) * cirrusFade * 0.34;

        // Lower marine-layer coastal cumulus puffs with warm golden rim & slate-blue belly
        const qx = dx * cumInv;
        const qz = dz * cumInv;
        const b1 = Math.sin(qx * 0.72 + qz * 0.58) * Math.cos(qz * 0.85 - qx * 0.42);
        const b2 = Math.sin(qx * 1.65 - qz * 1.15 + b1 * 1.1) * 0.5;
        const b3 = Math.cos(qx * 3.1 + qz * 2.4) * 0.22;
        const cumMask = smoothstepJS(0.12, 0.72, b1 * 0.6 + b2 + b3 + 0.16) * cumFade * 0.52;

        // Directional sunlit rim shading on clouds
        const rimGlow = s2 * 0.72 + 0.28;
        const clLitR = mixJS(0.76, 1.04, rimGlow);
        const clLitG = mixJS(0.82, 0.92, rimGlow);
        const clLitB = mixJS(0.88, 0.72, rimGlow);

        const clDarkR = 0.26, clDarkG = 0.36, clDarkB = 0.49;
        const cumLight = clamp01(0.38 + 0.62 * rimGlow + smoothstepJS(0.03, 0.16, upY) * 0.25);

        r = mixJS(r, clLitR, cirrus);
        g = mixJS(g, clLitG, cirrus);
        b = mixJS(b, clLitB, cirrus);

        r = mixJS(r, mixJS(clDarkR, clLitR, cumLight), cumMask);
        g = mixJS(g, mixJS(clDarkG, clLitG, cumLight), cumMask);
        b = mixJS(b, mixJS(clDarkB, clLitB, cumLight), cumMask);
      }

      // 3. Left Torrey Pines sandstone bluffs rising gently above the left horizon (-X)
      const leftMask = smoothstepJS(-0.14, -0.42, dx);
      if (leftMask > 0.001) {
        const bluffRidge =
          0.115 +
          0.038 * Math.sin(dz * 5.2 + 0.6) +
          0.022 * Math.cos(dz * 11.4 - 0.4) +
          0.012 * Math.sin(dz * 21.0);
        const bluffHeightMask = smoothstepJS(bluffRidge + 0.028, bluffRidge - 0.018, dy) *
          smoothstepJS(-0.42, -0.14, dy);
        const bluffAlpha = leftMask * bluffHeightMask;
        if (bluffAlpha > 0.001) {
          const strata = Math.sin(dy * 64.0 + Math.sin(dz * 9.0) * 1.4) * 0.5 + 0.5;
          const crown = smoothstepJS(bluffRidge - 0.045, bluffRidge - 0.008, dy);
          let br = mixJS(bluffDarkR, bluffLightR, 0.38 + 0.62 * strata);
          let bg = mixJS(bluffDarkG, bluffLightG, 0.38 + 0.62 * strata);
          let bb = mixJS(bluffDarkB, bluffLightB, 0.38 + 0.62 * strata);
          br = mixJS(br, chaparralR, crown * 0.62);
          bg = mixJS(bg, chaparralG, crown * 0.62);
          bb = mixJS(bb, chaparralB, crown * 0.62);

          // Subtle coastal atmospheric warmth on distant bluffs
          const bluffHaze = smoothstepJS(-0.12, 0.04, dy) * 0.18;
          br = mixJS(br, hR * 0.72, bluffHaze);
          bg = mixJS(bg, hG * 0.72, bluffHaze);
          bb = mixJS(bb, hB * 0.72, bluffHaze);

          r = mixJS(r, br, bluffAlpha);
          g = mixJS(g, bg, bluffAlpha);
          b = mixJS(b, bb, bluffAlpha);
        }
      }

      // 4. Lower hemisphere: vivid turquoise Pacific strip (+X), coastal asphalt corridor, dark underbody (-Y)
      if (belowHorizon > 0.001) {
        // Right Pacific Ocean reflection strip (+X hemisphere)
        const oceanSide = smoothstepJS(0.04, 0.26, dx);
        let seaR = mixJS(oceanDeepR, oceanShallowR, nearshore * 0.85);
        let seaG = mixJS(oceanDeepG, oceanShallowG, nearshore * 0.85);
        let seaB = mixJS(oceanDeepB, oceanShallowB, nearshore * 0.85);

        // Controlled coastal-blue Fresnel sky sheen (keeps turquoise-sapphire rich, never flat grey!)
        const reflAmt = oceanFresnel * 0.34;
        seaR = mixJS(seaR, midR * 0.65, reflAmt);
        seaG = mixJS(seaG, midG * 0.78, reflAmt);
        seaB = mixJS(seaB, midB * 0.88, reflAmt);

        // Tight golden solar reflection path shimmering across the Pacific strip
        const az = dx * shx + dz * shz;
        const azPos = az > 0 ? az : 0;
        const az4 = azPos * azPos * azPos * azPos;
        const sunGlintPath = az4 * az4 * az4 * azPos * azPos * sunGlintVert;
        seaR += sunGlintPath * 1.15;
        seaG += sunGlintPath * 0.85;
        seaB += sunGlintPath * 0.42;

        // Clean dark coastal highway asphalt + subtle horizon sheen along corridor
        let grR = mixJS(asphaltR, hR * 0.38, roadFresnel);
        let grG = mixJS(asphaltG, hG * 0.38, roadFresnel);
        let grB = mixJS(asphaltB, hB * 0.38, roadFresnel);

        // Warm sand/bluff transition on left-lower ground
        const leftGround = smoothstepJS(-0.12, -0.45, dx) * leftGroundVert;
        grR = mixJS(grR, bluffLightR * 0.42, leftGround * 0.62);
        grG = mixJS(grG, bluffLightG * 0.42, leftGround * 0.62);
        grB = mixJS(grB, bluffLightB * 0.42, leftGround * 0.62);

        // Combine vivid Pacific ocean strip on right with highway asphalt/sand ground
        let lowR = mixJS(grR, seaR, oceanSide * oceanVertFade);
        let lowG = mixJS(grG, seaG, oceanSide * oceanVertFade);
        let lowB = mixJS(grB, seaB, oceanSide * oceanVertFade);

        // Smooth transition to clean dark underbody/cabin bounce straight down
        lowR = mixJS(lowR, nadirR, nadirFade);
        lowG = mixJS(lowG, nadirG, nadirFade);
        lowB = mixJS(lowB, nadirB, nadirFade);

        r = mixJS(r, lowR, belowHorizon);
        g = mixJS(g, lowG, belowHorizon);
        b = mixJS(b, lowB, belowHorizon);
      }

      // Filmic soft shoulder compression so bright solar core never clips harshly in 8-bit env map
      const tr = r / (1 + r * 0.30);
      const tg = g / (1 + g * 0.30);
      const tb = b / (1 + b * 0.30);

      data[ptr++] = srgbLut[Math.min(4095, (clamp01(tr) * 4095) | 0)];
      data[ptr++] = srgbLut[Math.min(4095, (clamp01(tg) * 4095) | 0)];
      data[ptr++] = srgbLut[Math.min(4095, (clamp01(tb) * 4095) | 0)];
      data[ptr++] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Custom TSL Golden-Hour California Atmospheric Sky + Lit Marine-Layer Clouds:
 * - Physically-inspired Rayleigh + Mie sky scattering: deep cerulean zenith ->
 *   crisp coastal sky -> glowing golden-apricot horizon seamlessly matched to scene fog
 * - Crisp HDR solar disc (> 1.15 luminance for subtle filmic selective bloom kiss)
 *   + realistic forward-scattered Mie golden aureole halo
 * - Two-layer lit coastal clouds: high wispy cirrus streaks + lower sunlit cumulus puffs
 *   with directional sun-rim golden highlights & cool slate-blue undersides
 */
export function createSkyDome(biome) {
  const uZenith = uniform(color(biome.sky.zenith));
  const uMid = uniform(color(biome.sky.mid));
  const uHorizon = uniform(color(biome.sky.horizon));
  const uSunColor = uniform(color(biome.sky.sunColor));
  const uSunDir = uniform(new THREE.Vector3(...biome.sky.sunDir).normalize());
  const uFogColor = uniform(color(biome.sky.fogColor || biome.sky.horizon));

  const mat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  mat.colorNode = Fn(() => {
    const dir = normalize(positionLocal);
    const y = clamp(dir.y, 0.0, 1.0);
    const oneMinusY = max(float(1.0).sub(y), float(0.0001));

    // NaN-safe horizontal azimuth alignment with sun direction
    const dirHoriz = vec2(dir.x, dir.z);
    const dirHorizUnit = dirHoriz.div(max(length(dirHoriz), float(0.0001)));
    const sunHoriz = vec2(uSunDir.x, uSunDir.z);
    const sunHorizUnit = sunHoriz.div(max(length(sunHoriz), float(0.0001)));
    const sunAzimuth = clamp(dot(dirHorizUnit, sunHorizUnit).mul(0.5).add(0.5), 0.0, 1.0);

    // 1. Physically-inspired Rayleigh elevation gradient + directional golden-apricot horizon
    const rayleighAirMass = pow(oneMinusY, 3.2);
    const lowBlend = smoothstep(0.0, 0.24, y);
    const highBlend = smoothstep(0.14, 0.72, y);

    // Warm golden-apricot horizon facing the ocean sun; cool coastal mist away from sun
    const warmApricot = mix(uHorizon, color('#ffc98a'), float(0.32));
    const coolCoastalMist = mix(uHorizon, uFogColor, float(0.52));
    const horizonBand = mix(coolCoastalMist, warmApricot, pow(sunAzimuth, 1.45));

    let col = mix(horizonBand, uMid, lowBlend);
    col = mix(col, uZenith, highBlend);

    // 2. Forward-scattered Mie golden aureole + crisp HDR solar disc
    const sunDot = clamp(dot(dir, uSunDir), 0.0, 1.0);
    const sunDotSafe = max(sunDot, float(0.0001));

    // Broad warm forward atmospheric scatter (kept well below bloom threshold so sky stays crisp)
    const mieWide = pow(sunDotSafe, 4.2).mul(float(0.16).add(rayleighAirMass.mul(0.18)));
    const mieHalo = pow(sunDotSafe, 28.0).mul(0.24);
    const mieCorona = pow(sunDotSafe, 260.0).mul(0.55);
    // Crisp realistic California solar disc pushed cleanly above bloom threshold
    const sunDisc = smoothstep(0.99948, 0.99990, sunDot).mul(1.65);

    const aureoleTint = mix(color('#ffce8a'), uSunColor, smoothstep(0.72, 0.99, sunDot));
    col = col.add(aureoleTint.mul(mieWide.add(mieHalo)));
    col = col.add(uSunColor.mul(mieCorona.add(sunDisc)));

    // 3. Multi-layered California coastal clouds (drifting gently with time)
    // Layer A: High translucent wispy Pacific cirrus streaks
    const cirrusProj = dir.xz.div(y.add(0.19));
    const cCoord1 = cirrusProj.mul(vec2(0.36, 0.78)).add(vec2(time.mul(0.0028), time.mul(0.0062)));
    const cCoord2 = cirrusProj.mul(vec2(1.18, 0.30)).add(vec2(time.mul(-0.0022), time.mul(0.0044)));

    const cWarp = mx_noise_float(vec3(cCoord2.x, cCoord2.y, float(2.1))).mul(0.55);
    const cFbm = mx_fractal_noise_float(vec3(cCoord1.x.add(cWarp), cCoord1.y.sub(cWarp.mul(0.6)), float(1.7)), 4, 2.08, 0.50);
    const cDetail = mx_noise_float(vec3(cCoord2.x.mul(1.7), cCoord2.y.mul(1.7), float(5.4)));
    const cirrusShape = smoothstep(0.08, 0.56, cFbm.mul(0.74).add(cDetail.mul(0.32)));
    const cirrusFade = smoothstep(0.04, 0.17, y).mul(smoothstep(0.95, 0.34, y));
    const cirrusAlpha = cirrusShape.mul(cirrusFade).mul(0.38);

    const cirrusColor = mix(color('#f2f6fb'), uSunColor, pow(sunDotSafe, 2.4).mul(0.62));
    col = mix(col, cirrusColor, cirrusAlpha);

    // Layer B: Lower sunlit coastal cumulus puffs near the Pacific horizon with sun-rim shading
    const cumProj = dir.xz.div(y.add(0.095));
    const cumDrift = vec2(time.mul(0.0018), time.mul(0.0048));
    const cumCoord = cumProj.mul(0.34).add(cumDrift);

    const cumBase = mx_fractal_noise_float(vec3(cumCoord.x, cumCoord.y, float(3.2)), 4, 2.05, 0.52);
    const cumBillow = float(1.0).sub(abs(mx_noise_float(vec3(cumCoord.x.mul(1.65), cumCoord.y.mul(1.65), float(7.1)))));
    const cumDensity = smoothstep(0.06, 0.58, cumBase.mul(0.72).add(cumBillow.mul(0.34)).sub(0.08));

    // Directional self-shadow tap shifted toward sun azimuth for golden-cream edges & cool undersides
    const sunStep = sunHorizUnit.mul(0.22);
    const cumSunSample = mx_fractal_noise_float(
      vec3(cumCoord.x.add(sunStep.x), cumCoord.y.add(sunStep.y), float(3.2)),
      3,
      2.05,
      0.52
    );
    const rimLit = clamp(cumBase.sub(cumSunSample).mul(2.1).add(0.56), 0.0, 1.0);
    const forwardScatter = pow(sunDotSafe, 4.5).mul(0.45);

    const cloudShadow = mix(color('#6b85a1'), color('#8fa4b8'), sunAzimuth.mul(0.55));
    const cloudHighlight = mix(color('#f8f3e8'), color('#ffe2ad'), clamp(pow(sunDotSafe, 1.6).mul(0.85).add(0.20), 0.0, 1.0));
    let cumColor = mix(cloudShadow, cloudHighlight, clamp(rimLit.add(forwardScatter.mul(0.5)), 0.0, 1.0));
    // Warm golden silver-lining along thin cumulus edges facing the sun
    const edgeMask = smoothstep(0.05, 0.35, cumDensity).mul(smoothstep(0.85, 0.30, cumDensity));
    cumColor = cumColor.add(uSunColor.mul(edgeMask.mul(forwardScatter).mul(0.45)));

    const cumBandFade = smoothstep(0.022, 0.082, y).mul(smoothstep(0.30, 0.11, y));
    const cumAlpha = cumDensity.mul(cumBandFade).mul(0.68);
    col = mix(col, cumColor, cumAlpha);

    // 4. Seamless aerial perspective horizon fog blend so distant Pacific & bluffs melt invisibly into sky
    const fogHorizonTarget = mix(uFogColor, warmApricot, pow(sunAzimuth, 2.2).mul(0.46));
    const aerialHorizon = smoothstep(0.085, 0.002, y);
    col = mix(col, fogHorizonTarget, aerialHorizon.mul(0.78));

    // Clean below-horizon fallback so no seam ever shows behind ocean/fog
    const belowHoriz = smoothstep(0.004, -0.04, dir.y);
    col = mix(col, fogHorizonTarget.mul(0.92), belowHoriz);

    return col;
  })();

  const geo = new THREE.SphereGeometry(760, 64, 40);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = -10;
  return { mesh, uniforms: { uZenith, uMid, uHorizon, uSunColor, uSunDir, uFogColor } };
}

/**
 * Shared coastal highway curve approximation X(z) matching createHighwayWorld.roadCurveX(z)
 * so shoreline surf lines, wet tidal wash, and shallow turquoise water hug the curved sandy cove.
 */
function coastCurveNode(zNode) {
  const distAhead = clamp(zNode.negate(), 0.0, 520.0);
  const curveRamp = clamp(distAhead, 0.0, 280.0).div(280.0);
  return sin(distAhead.mul(0.0042)).mul(5.2).add(pow(max(curveRamp, float(0.0001)), 2.2).mul(14.0));
}

/**
 * Evaluate multi-directional rolling Pacific ocean swells (height + analytical dH/dx, dH/dz)
 * so vertex displacement and fragment wave normals match 100% with zero aliasing!
 */
function evaluatePacificSwells(seaX, seaZ, shoreX, worldZ) {
  // Smooth shore damping (keeps dry sand & highway clear) + far-horizon damping (razor-clean horizon)
  const shoreDamp = smoothstep(16.0, 52.0, shoreX);
  const distApprox = length(vec2(seaX, worldZ));
  const farDamp = smoothstep(700.0, 220.0, distApprox);
  const swellEnv = shoreDamp.mul(farDamp);

  // Wave 1: Primary long Pacific groundswell rolling shoreward (-X, slight +Z)
  const p1 = seaX.mul(0.125).add(seaZ.mul(-0.052)).add(time.mul(1.18));
  const h1 = sin(p1).add(sin(p1.mul(2.0)).mul(0.20)).mul(0.32);
  const d1 = cos(p1).add(cos(p1.mul(2.0)).mul(0.40)).mul(0.32);

  // Wave 2: Secondary oblique Pacific cross-swell
  const p2 = seaX.mul(0.185).add(seaZ.mul(0.142)).add(time.mul(1.48));
  const h2 = sin(p2).add(sin(p2.mul(2.0)).mul(0.16)).mul(0.18);
  const d2 = cos(p2).add(cos(p2.mul(2.0)).mul(0.32)).mul(0.18);

  // Wave 3: Mid-period coastal wind wave (builds crisp nearshore breaker ridges)
  const p3 = seaX.mul(0.39).add(seaZ.mul(-0.11)).add(time.mul(2.05));
  const h3 = sin(p3).mul(0.085);
  const d3 = cos(p3).mul(0.085);

  // Wave 4: Shorter choppy cross-wavelet
  const p4 = seaX.mul(0.56).add(seaZ.mul(0.48)).add(time.mul(2.55));
  const h4 = sin(p4).mul(0.042);
  const d4 = cos(p4).mul(0.042);

  // Gentle shallow swash oscillation right along the beach tide line
  const swashZone = smoothstep(12.0, 20.0, shoreX).mul(smoothstep(34.0, 20.0, shoreX));
  const swashH = sin(shoreX.mul(0.36).add(time.mul(1.55))).mul(0.055).mul(swashZone);

  const height = h1.add(h2).add(h3).add(h4).mul(swellEnv).add(swashH);
  const dHdx = d1.mul(0.125).add(d2.mul(0.185)).add(d3.mul(0.39)).add(d4.mul(0.56)).mul(swellEnv);
  const dHdz = d1.mul(-0.052).add(d2.mul(0.142)).add(d3.mul(-0.11)).add(d4.mul(0.48)).mul(swellEnv);

  return { height, dHdx, dHdz, swellEnv };
}

/**
 * Custom TSL Pacific Ocean + Vertex-Displaced Rolling Swells + HDR Sun Glitter + Layered Surf:
 * - Non-linearly subdivided 120x140 ocean surface (x = 10..760, z = -860..+60) with denser
 *   nearshore vertex density and real TSL vertex wave displacement (mat.positionNode)
 * - Analytical swell normals + multi-octave wind chop & fine sun-sparkle capillary ripples
 * - Authentic San Diego turquoise-emerald shallow (#2a8f96) -> deep Pacific sapphire-cobalt (#113752),
 *   sunlit turquoise subsurface scatter in wave crests, richly saturated Fresnel sky reflection,
 *   and crisp HDR diamond sun glitter (> 1.35 peak for WebGPU selective bloom!)
 * - Multi-band curling whitewater surf lines + lacy cellular Worley foam + wet reflective tidal wash
 */
export function createPacificOcean(biome, uTravelZ) {
  const uSunDir = uniform(new THREE.Vector3(...biome.sky.sunDir).normalize());
  const uHorizon = uniform(color(biome.sky.horizon));
  const uSkyMid = uniform(color(biome.sky.mid));
  const uSunColor = uniform(color(biome.sky.sunColor));

  const mat = new THREE.MeshBasicNodeMaterial({
    fog: true,
  });

  // Real TSL vertex displacement: rolling multi-directional Pacific swells heave the mesh physically
  mat.positionNode = Fn(() => {
    const pos = positionLocal;
    const seaX = pos.x;
    const seaZ = pos.z.sub(uTravelZ);
    const shoreX = seaX.sub(coastCurveNode(pos.z));
    const swells = evaluatePacificSwells(seaX, seaZ, shoreX, pos.z);
    return vec3(pos.x, pos.y.add(swells.height), pos.z);
  })();

  mat.colorNode = Fn(() => {
    const wp = positionWorld;
    const seaX = wp.x;
    const seaZ = wp.z.sub(uTravelZ);
    const coastCurve = coastCurveNode(wp.z);
    const shoreX = seaX.sub(coastCurve);

    // 1. Analytical swell geometry + multi-octave wind chop & fine capillary sparkle ripples
    const swells = evaluatePacificSwells(seaX, seaZ, shoreX, wp.z);
    const viewVec = cameraPosition.sub(wp);
    const viewDist = max(length(viewVec), float(0.001));
    const viewDir = viewVec.div(viewDist);

    const chopFade = smoothstep(540.0, 55.0, viewDist);
    const capFade = smoothstep(380.0, 25.0, viewDist);

    // Mid coastal wind chop (two counter-drifting octaves)
    const chop1A = mx_noise_float(vec3(seaX.mul(0.16).add(time.mul(0.24)), seaZ.mul(0.13).sub(time.mul(0.12)), time.mul(0.36)));
    const chop1B = mx_noise_float(vec3(seaX.mul(0.16).add(time.mul(0.24)).add(0.45), seaZ.mul(0.13).sub(time.mul(0.12)).add(0.35), time.mul(0.36).add(2.7)));

    const chop2A = mx_noise_float(vec3(seaX.mul(0.48).sub(time.mul(0.35)), seaZ.mul(0.42).add(time.mul(0.28)), time.mul(0.62)));
    const chop2B = mx_noise_float(vec3(seaX.mul(0.48).sub(time.mul(0.35)).add(0.6), seaZ.mul(0.42).add(time.mul(0.28)).sub(0.5), time.mul(0.62).add(4.1)));

    // Fine high-frequency sun-sparkle capillary wavelets
    const capA = mx_noise_float(vec3(seaX.mul(1.55).add(time.mul(0.85)), seaZ.mul(1.32).sub(time.mul(0.62)), time.mul(1.25)));
    const capB = mx_noise_float(vec3(seaX.mul(1.75).sub(time.mul(0.72)), seaZ.mul(1.48).add(time.mul(0.58)), time.mul(1.38).add(6.3)));

    const nx = swells.dHdx.negate().mul(1.25)
      .add(chop1A.mul(0.14).add(chop2A.mul(0.11)).mul(chopFade))
      .add(capA.mul(0.065).mul(capFade));
    const nz = swells.dHdz.negate().mul(1.25)
      .add(chop1B.mul(0.13).add(chop2B.mul(0.10)).mul(chopFade))
      .add(capB.mul(0.060).mul(capFade));

    const waterNormal = normalize(vec3(nx, float(1.0), nz));

    // Tighter capillary normal for crisp diamond sun-glitter facets
    const glitterNormal = normalize(vec3(
      nx.add(capA.mul(0.12).mul(capFade)),
      float(1.0),
      nz.add(capB.mul(0.11).mul(capFade))
    ));

    const ndv = clamp(dot(waterNormal, viewDir), 0.0, 1.0);
    const fresnel = float(0.025).add(float(0.975).mul(pow(max(float(1.0).sub(ndv), float(0.0001)), 4.6)));

    // 2. Authentic San Diego depth optics: turquoise-emerald shallow -> sapphire-cobalt deep
    const shoalNoise = mx_noise_float(vec3(shoreX.mul(0.04), seaZ.mul(0.025), float(1.4))).mul(12.0);
    const shoreDist = clamp(shoreX.add(shoalNoise).sub(16.0).div(135.0), 0.0, 1.0);

    const shallowCol = color('#2a8f96'); // Translucent turquoise-emerald coastal cove
    const midCol = color('#195d75');     // Vibrant Pacific teal-blue
    const deepCol = color('#113752');    // Deep Pacific sapphire-cobalt offshore

    let waterCol = mix(shallowCol, midCol, smoothstep(0.0, 0.36, shoreDist));
    waterCol = mix(waterCol, deepCol, smoothstep(0.24, 0.88, shoreDist));

    // Wave trough/crest light modulation so rolling swells read sculpted from the Cybercab cabin
    const crestLift = clamp(swells.height.mul(0.95).add(chop1A.mul(0.18)), -0.35, 0.55);
    waterCol = waterCol.mul(float(0.86).add(crestLift.mul(0.36)));

    // 3. Sunlit turquoise subsurface scattering (SSS) glowing inside sun-facing wave crests
    const sssDir = normalize(uSunDir.negate().add(waterNormal.mul(0.42)));
    const sssForward = pow(max(clamp(dot(viewDir, sssDir), 0.0, 1.0), float(0.0001)), 2.6);
    const sssSunFacing = clamp(dot(waterNormal, uSunDir).mul(0.5).add(0.5), 0.0, 1.0);
    const crestThin = smoothstep(-0.04, 0.42, swells.height.add(chop1A.mul(0.12)));
    const sssStrength = crestThin.mul(sssForward.mul(0.85).add(sssSunFacing.mul(0.35)))
      .mul(mix(float(0.95), float(0.52), shoreDist));
    waterCol = waterCol.add(color('#2ec4b6').mul(sssStrength.mul(0.46)));

    // 4. Richly saturated Fresnel sky reflection (stays vivid Pacific blue-gold, never flat grey)
    const reflDir = reflect(viewDir.negate(), waterNormal);
    const reflY = clamp(reflDir.y, 0.0, 1.0);
    const reflSun = clamp(dot(reflDir, uSunDir), 0.0, 1.0);

    let skyRefl = mix(uHorizon.mul(0.86), uSkyMid.mul(0.84), smoothstep(0.0, 0.34, reflY));
    skyRefl = mix(skyRefl, color('#205b9e'), smoothstep(0.28, 0.82, reflY));
    skyRefl = skyRefl.add(uSunColor.mul(pow(max(reflSun, float(0.0001)), 6.0).mul(0.28)));

    const reflFactor = clamp(fresnel.mul(0.68).add(0.05), 0.0, 0.66);
    waterCol = mix(waterCol, skyRefl, reflFactor);

    // 5. Crisp HDR sparkling golden sun glitter (> 1.35 peak on tight wave facets for selective bloom!)
    const halfRaw = uSunDir.add(viewDir);
    const halfVec = halfRaw.div(max(length(halfRaw), float(0.0001)));
    const ndh = clamp(dot(waterNormal, halfVec), 0.0, 1.0);
    const ndhGlitter = clamp(dot(glitterNormal, halfVec), 0.0, 1.0);

    const specBroad = pow(max(ndh, float(0.0001)), 34.0).mul(0.18);
    const specMid = pow(max(ndhGlitter, float(0.0001)), 195.0).mul(0.76);

    // Sharp sparkling micro-facets dancing across the late-afternoon solar path
    const sparkleCell = smoothstep(0.14, 0.58, capA.mul(0.55).add(capB.mul(0.45)).add(0.18));
    const specDiamond = pow(max(ndhGlitter, float(0.0001)), 380.0)
      .mul(float(1.55).add(sparkleCell.mul(1.75)));

    const glitterTint = mix(color('#ffdfa0'), uSunColor, float(0.65));
    waterCol = waterCol.add(glitterTint.mul(specBroad.add(specMid).add(specDiamond)));

    // 6. Multi-band curling whitewater surf + lacy cellular Worley foam + wet reflective tidal wash
    const surfZone = smoothstep(58.0, 34.0, shoreX).mul(smoothstep(11.5, 16.0, shoreX));
    const innerSurf = smoothstep(38.0, 20.0, shoreX).mul(smoothstep(12.0, 15.5, shoreX));

    // Shoreline wave warp so surf lines curve organically along the sandy cove
    const surfWarp = mx_noise_float(vec3(shoreX.mul(0.08), seaZ.mul(0.045), time.mul(0.14))).mul(2.4);
    const wavePhase = shoreX.mul(0.43).add(time.mul(1.52)).add(surfWarp);

    // Band 1: Outer breaking Pacific swell curl
    const outerCrest = smoothstep(0.62, 0.95, sin(wavePhase));
    // Band 2: Secondary mid-cove tumbling whitewater line
    const midCrest = smoothstep(0.68, 0.97, sin(wavePhase.mul(1.48).add(1.8).add(chop1A.mul(1.35))));
    // Band 3: Inner rhythmic swash surge rolling onto the wet sand
    const swashWave = sin(shoreX.mul(0.58).add(time.mul(1.85)).add(surfWarp.mul(0.75)));
    const swashEdge = smoothstep(0.42, 0.92, swashWave).mul(smoothstep(26.5, 14.0, shoreX));

    // Lacy cellular foam webbing (Worley cell walls = bright interconnected seafoam bubbles!)
    const foamCoord = vec2(shoreX.mul(0.78).add(time.mul(0.45)), seaZ.mul(0.48));
    const worleyWeb = mx_worley_noise_float(foamCoord.add(vec2(chop1A.mul(0.6), chop1B.mul(0.6))), 0.92);
    const laceMask = smoothstep(0.16, 0.56, worleyWeb);
    const foamFbm = smoothstep(-0.24, 0.44, mx_fractal_noise_float(vec3(shoreX.mul(0.32), seaZ.mul(0.18), time.mul(0.16)), 3, 2.0, 0.52));

    // Trailing frothy foam sheet behind each curling wave crest
    const trailingFoam = smoothstep(0.15, 0.78, sin(wavePhase.sub(0.55))).mul(laceMask).mul(foamFbm).mul(innerSurf).mul(0.68);
    const crestFoam = outerCrest.mul(0.78).add(midCrest.mul(0.55)).mul(mix(float(0.52), float(1.0), foamFbm)).mul(surfZone);

    // Wet reflective tidal wash right at the beach edge (shoreX = 12..22)
    const wetWashZone = smoothstep(23.5, 13.5, shoreX);
    const wetWashSheen = wetWashZone.mul(float(0.35).add(fresnel.mul(0.55)));
    const wetSandTint = mix(color('#6e6250'), skyRefl, clamp(fresnel.mul(0.82).add(0.18), 0.0, 0.85));
    waterCol = mix(waterCol, wetSandTint, wetWashSheen.mul(0.52));

    const totalFoam = clamp(
      crestFoam.add(trailingFoam).add(swashEdge.mul(mix(float(0.55), float(1.0), laceMask)).mul(0.82)),
      0.0,
      0.92
    );

    // Sunlit warm-ivory surf crests shaded gently with cool turquoise-grey in foam troughs (never blooms)
    const foamShadow = color('#b2cad4');
    const foamBright = color('#f1f0e8');
    const foamLit = mix(foamShadow, foamBright, clamp(dot(waterNormal, uSunDir).mul(0.5).add(0.55), 0.0, 1.0));
    waterCol = mix(waterCol, foamLit, totalFoam);

    return waterCol;
  })();

  // Non-linearly subdivided 120x140 ocean plane spanning beach x=10 -> horizon x=760, z=-860..+60
  // Higher vertex concentration near the sandy cove & foreground swells, stretching cleanly to horizon!
  const geo = new THREE.PlaneGeometry(1, 1, 120, 140);
  geo.rotateX(-Math.PI / 2);
  const posAttr = geo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const uX = posAttr.getX(i) + 0.5;   // 0 at beach -> 1 at horizon
    const uZ = 0.5 - posAttr.getZ(i);   // 0 near/behind car (+60) -> 1 far ahead (-860)

    const wx = 10.0 + 750.0 * (0.16 * uX + 0.84 * Math.pow(uX, 2.05));
    const wz = 60.0 - 920.0 * (0.24 * uZ + 0.76 * Math.pow(uZ, 1.85));

    posAttr.setX(i, wx);
    posAttr.setY(i, 0);
    posAttr.setZ(i, wz);
  }
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(0, -2.05, 0);
  mesh.frustumCulled = false; // Prevent frustum popping from GPU vertex swell displacement
  return { mesh, uniforms: { uSunDir, uHorizon, uSkyMid, uSunColor } };
}

/**
 * Shared highway lane geometry & surface masks for createAsphaltMaterial so colorNode,
 * roughnessNode, normalNode, and emissiveNode align pixel-for-pixel.
 */
function evaluateHighwaySurface(roadUV, uTravelZ) {
  const u = roadUV.x;
  const dist = roadUV.y.mul(520.0).add(uTravelZ);

  // Twin polished wheel tracks inside all 3 highway lanes (left, Cybercab center, right coastal)
  const track = (centerU) => smoothstep(0.052, 0.0, abs(u.sub(centerU)));
  const tireTrack = clamp(
    track(0.175).add(track(0.285))
      .add(track(0.440)).add(track(0.560))
      .add(track(0.720)).add(track(0.830)),
    0.0,
    1.0
  );

  // Subtle oil-darkened center strip inside each lane
  const laneCenterOil = clamp(
    smoothstep(0.048, 0.0, abs(u.sub(0.230)))
      .add(smoothstep(0.048, 0.0, abs(u.sub(0.500))))
      .add(smoothstep(0.048, 0.0, abs(u.sub(0.775)))),
    0.0,
    1.0
  );

  // Rough dry coastal sun-baked outer shoulders
  const shoulderMask = clamp(smoothstep(0.105, 0.035, u).add(smoothstep(0.895, 0.965, u)), 0.0, 1.0);

  // Multi-scale asphalt aggregate grain & weathering
  const macroPatch = mx_fractal_noise_float(vec3(u.mul(12.0), dist.mul(0.065), float(0.7)), 3, 2.0, 0.5);
  const fineGrit = mx_noise_float(vec3(u.mul(118.0), dist.mul(4.1), float(1.3)));
  const microMineral = mx_noise_float(vec3(u.mul(255.0), dist.mul(9.2), float(3.9)));

  // Faint sealed black-tar expansion joints (every ~28m) + subtle longitudinal paving cold joint
  const crackWarp = mx_noise_float(vec3(u.mul(8.0), dist.mul(0.12), float(2.4))).mul(0.024);
  const jointCycle = abs(fract(dist.div(28.0).add(crackWarp)).sub(0.5));
  const transverseTar = smoothstep(0.0055, 0.0014, jointCycle).mul(smoothstep(0.02, 0.08, u)).mul(smoothstep(0.98, 0.92, u));
  const seamWarp = mx_noise_float(vec3(u.mul(4.0), dist.mul(0.05), float(5.1))).mul(0.006);
  const longTar = smoothstep(0.0032, 0.0009, abs(u.sub(0.364).add(seamWarp))).mul(0.55);
  const tarMask = clamp(transverseTar.add(longTar), 0.0, 1.0);

  // Crisp California highway markings with slight realistic aggregate wear
  const paintWear = clamp(float(0.88).add(fineGrit.mul(0.20)).sub(tireTrack.mul(0.12)), 0.66, 1.0);

  // Left Caltrans double-yellow median stripe (u = 0.076 and u = 0.094)
  const yellow1 = smoothstep(0.0068, 0.0030, abs(u.sub(0.076)));
  const yellow2 = smoothstep(0.0068, 0.0030, abs(u.sub(0.094)));
  const doubleYellow = clamp(yellow1.add(yellow2), 0.0, 1.0).mul(paintWear);

  // Right solid white coastal fog line (u = 0.915)
  const rightFogLine = smoothstep(0.0085, 0.0038, abs(u.sub(0.915))).mul(paintWear);

  // Dashed white lane dividers (12m California cycle: 3.6m dash + 8.4m gap) at u = 0.36 & 0.64
  const cyclePos = fract(dist.div(12.0));
  const dashMask = smoothstep(0.04, 0.068, cyclePos).mul(smoothstep(0.375, 0.348, cyclePos));
  const laneDash1 = smoothstep(0.0074, 0.0030, abs(u.sub(0.36))).mul(dashMask);
  const laneDash2 = smoothstep(0.0074, 0.0030, abs(u.sub(0.64))).mul(dashMask);
  const whiteDashes = clamp(laneDash1.add(laneDash2), 0.0, 1.0).mul(paintWear);

  const anyPaint = clamp(doubleYellow.add(rightFogLine).add(whiteDashes), 0.0, 1.0);

  // Reflective California Botts' dots / cat's-eye road reflectors centered in the gap between dashes!
  // Centered at cyclePos = 0.71 (dead center between dash end 0.36 and next dash start 1.05)
  const dotZMask = smoothstep(0.014, 0.005, abs(cyclePos.sub(0.71)));
  const dotWhite1 = smoothstep(0.0052, 0.0018, abs(u.sub(0.36))).mul(dotZMask);
  const dotWhite2 = smoothstep(0.0052, 0.0018, abs(u.sub(0.64))).mul(dotZMask);
  const whiteBottsDot = clamp(dotWhite1.add(dotWhite2), 0.0, 1.0);

  // Subtle amber cat's-eye reflector tucked cleanly between the double-yellow median stripes
  const amberZMask = smoothstep(0.014, 0.005, abs(cyclePos.sub(0.21)));
  const amberBottsDot = smoothstep(0.0046, 0.0016, abs(u.sub(0.085))).mul(amberZMask);

  const anyBottsDot = clamp(whiteBottsDot.add(amberBottsDot), 0.0, 1.0);

  return {
    u,
    dist,
    tireTrack,
    laneCenterOil,
    shoulderMask,
    macroPatch,
    fineGrit,
    microMineral,
    tarMask,
    doubleYellow,
    rightFogLine,
    whiteDashes,
    anyPaint,
    whiteBottsDot,
    amberBottsDot,
    anyBottsDot,
  };
}

/**
 * Custom TSL Micro-Detailed California Coastal Highway Asphalt Material:
 * - MeshStandardNodeMaterial with full PBR colorNode, variable roughnessNode, procedural
 *   micro-aggregate normalNode relief, and subtle HDR emissiveNode on Botts' dots!
 * - Weathered dark charcoal asphalt (#37383d), polished sun-glinting tire tracks (~0.48 rough),
 *   dry sun-baked aggregate shoulders (~0.88 rough), mineral grit sparkle, sealed tar seams,
 *   double-yellow median, white fog line, dashed lane dividers, and warm-glinting Botts' dots!
 */
export function createAsphaltMaterial(biome, uTravelZ) {
  const uSunDir = uniform(new THREE.Vector3(...biome.sky.sunDir).normalize());
  const uHorizon = uniform(color(biome.sky.horizon));
  const uWetness = uniform(float(0.16));

  const mat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.78,
    metalness: 0.04,
  });

  // 1. Rich weathered California charcoal asphalt albedo + markings + horizon grazing sheen
  mat.colorNode = Fn(() => {
    const s = evaluateHighwaySurface(uv(), uTravelZ);

    // Weathered dark charcoal coastal asphalt (#37383d) with macro wear & fine aggregate quartz sparkle
    const mineralSparkle = smoothstep(0.52, 0.84, s.microMineral).mul(0.048);
    let base = color('#37383d')
      .add(vec3(s.macroPatch.mul(0.022).add(s.fineGrit.mul(0.024)).add(mineralSparkle)));

    // Slightly warmer sun-bleached dusty coastal shoulders
    base = mix(base, color('#484647'), s.shoulderMask.mul(0.45));

    // Burnished slightly darker longitudinal tire-wear grooves & faint center-lane oil sheen
    base = base.sub(vec3(s.tireTrack.mul(0.024).add(s.laneCenterOil.mul(0.012))));

    // Sealed glossy black-tar expansion cracks & paving seams
    base = mix(base, color('#1f2024'), s.tarMask.mul(0.78));

    // Crisp California highway markings
    base = mix(base, color('#e7b446'), s.doubleYellow.mul(0.94));
    base = mix(base, color('#ebeae4'), s.rightFogLine.mul(0.93));
    base = mix(base, color('#eae9e3'), s.whiteDashes.mul(0.90));

    // Raised Botts' dot ceramic body
    base = mix(base, color('#f4f1e6'), s.whiteBottsDot.mul(0.92));
    base = mix(base, color('#f0b64a'), s.amberBottsDot.mul(0.92));

    // Subtle sun-grazing golden coastal horizon sheen (stronger in polished tire tracks & tar seams)
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const grazing = pow(max(clamp(float(1.0).sub(abs(viewDir.y)), 0.0, 1.0), float(0.0001)), 4.4);
    const sheenMask = float(0.65).add(s.tireTrack.mul(0.65)).add(s.tarMask.mul(0.85));
    const sheenAmt = clamp(grazing.mul(uWetness.mul(0.58).add(0.09)).mul(sheenMask), 0.0, 0.42);
    base = mix(base, uHorizon.mul(0.58), sheenAmt);

    return base;
  })();

  // 2. Physically-grounded variable roughness (smooth tire tracks ~0.48 -> rough shoulders ~0.88)
  mat.roughnessNode = Fn(() => {
    const s = evaluateHighwaySurface(uv(), uTravelZ);

    // Base weathered asphalt ~0.80, modulated by micro-grit porosity
    let rough = float(0.80).add(s.fineGrit.mul(0.06)).sub(s.macroPatch.mul(0.04));

    // Polished sun-glinting longitudinal tire tracks (~0.48)
    rough = mix(rough, float(0.48), s.tireTrack.mul(0.88));

    // Rougher dry sun-baked aggregate shoulders (~0.88)
    rough = mix(rough, float(0.88), s.shoulderMask.mul(0.85));

    // Crisper thermoplastic painted highway lines (~0.65)
    rough = mix(rough, float(0.65), s.anyPaint);

    // Smooth rubberized bitumen tar seams (~0.34) catch momentary sunlight glints
    rough = mix(rough, float(0.34), s.tarMask);

    // Glossy cat's-eye reflector lens (~0.14)
    rough = mix(rough, float(0.14), s.anyBottsDot);

    // Respect uWetness uniform dynamically
    rough = rough.mul(float(1.0).sub(clamp(uWetness.sub(0.16), 0.0, 0.84).mul(0.55)));
    return clamp(rough, 0.12, 0.94);
  })();

  // 3. Procedural micro-aggregate normal relief + subtle tire ruts & paving waviness
  mat.normalNode = Fn(() => {
    const roadUV = uv();
    const u = roadUV.x;
    const dist = roadUV.y.mul(520.0).add(uTravelZ);

    const viewDist = max(length(cameraPosition.sub(positionWorld)), float(0.001));
    const gritFade = smoothstep(78.0, 8.0, viewDist);

    // Fine asphalt aggregate height finite-difference gradient in road space (velvety smooth, zero moire!)
    const gScaleU = float(96.0);
    const gScaleD = float(3.4);
    const eps = float(0.16);

    const hC = mx_noise_float(vec3(u.mul(gScaleU), dist.mul(gScaleD), float(2.2)));
    const hX = mx_noise_float(vec3(u.mul(gScaleU).add(eps), dist.mul(gScaleD), float(2.2)));
    const hZ = mx_noise_float(vec3(u.mul(gScaleU), dist.mul(gScaleD).add(eps), float(2.2)));

    // Subtle longitudinal wheel-track rut curvature + gentle coastal asphalt paving waviness
    const rutSlope = (centerU) => {
      const d = u.sub(centerU);
      return d.mul(smoothstep(0.06, 0.0, abs(d))).mul(0.45);
    };
    const rutsX = rutSlope(0.175).add(rutSlope(0.285))
      .add(rutSlope(0.440)).add(rutSlope(0.560))
      .add(rutSlope(0.720)).add(rutSlope(0.830));

    const roadWaveZ = cos(dist.mul(0.24)).mul(0.008).add(cos(dist.mul(0.61).add(u.mul(7.0))).mul(0.004));

    const nx = hC.sub(hX).mul(0.16).mul(gritFade).sub(rutsX);
    const nz = hC.sub(hZ).mul(0.16).mul(gritFade).add(roadWaveZ);

    const localPerturbed = normalize(vec3(nx, float(1.0), nz));
    return transformNormalToView(localPerturbed);
  })();

  // 4. Subtle HDR warm retroreflective glint (> 1.1) exclusively on California Botts' dots
  mat.emissiveNode = Fn(() => {
    const s = evaluateHighwaySurface(uv(), uTravelZ);
    const viewVec = cameraPosition.sub(positionWorld);
    const viewDist = max(length(viewVec), float(0.001));
    const viewDir = viewVec.div(viewDist);

    // Distance window: crisp sparkling glints through near/mid highway, cleanly faded before far aliasing
    const distFade = smoothstep(190.0, 24.0, viewDist).mul(smoothstep(3.2, 10.5, viewDist));

    // Retroreflective angular glint boosted at low forward-grazing sightlines + subtle shimmer pulse
    const grazingGlint = pow(max(clamp(float(1.0).sub(abs(viewDir.y)), 0.0, 1.0), float(0.0001)), 1.6);
    const shimmer = float(0.88).add(sin(s.dist.mul(0.52).add(time.mul(3.0))).mul(0.12));
    const glintEnergy = distFade.mul(float(0.68).add(grazingGlint.mul(0.68))).mul(shimmer);

    // White lane cat's-eye glints warm-ivory (~1.25 linear HDR); median cat's-eye glints warm amber (~1.18)
    const whiteGlint = color('#fff1cf').mul(s.whiteBottsDot).mul(glintEnergy).mul(1.38);
    const amberGlint = color('#ffbc4c').mul(s.amberBottsDot).mul(glintEnergy).mul(1.26);

    return whiteGlint.add(amberGlint);
  })();

  return { mat, uniforms: { uSunDir, uHorizon, uWetness } };
}
