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
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  time,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';

/**
 * Generate a lightweight procedural California coastal sky Cube/Equirectangular
 * environment texture so metallic surfaces (Cybercab brushed titanium dash,
 * display bezel rim, highway guardrails, gantries) reflect genuine golden-blue
 * sky and warm horizon light instead of black!
 */
export function createCoastalEnvTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // Rich coastal sky-to-horizon-to-ground gradient
  const g = ctx.createLinearGradient(0, 0, 0, canvas.height);
  g.addColorStop(0.0, '#2c6fb8');   // California zenith blue
  g.addColorStop(0.32, '#73addb');  // airy coastal sky
  g.addColorStop(0.49, '#fae6c2');  // warm golden-hour horizon band
  g.addColorStop(0.52, '#b5a28a');  // warm sunlit ground/sand bounce
  g.addColorStop(0.75, '#4c4b4e');  // asphalt bounce
  g.addColorStop(1.0, '#1c1e22');   // cabin underside
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Radiant golden sun lobe on right-front azimuth for realistic metallic highlights
  const sun = ctx.createRadialGradient(355, 112, 4, 355, 112, 72);
  sun.addColorStop(0.0, 'rgba(255, 248, 224, 1.0)');
  sun.addColorStop(0.35, 'rgba(255, 222, 165, 0.7)');
  sun.addColorStop(1.0, 'rgba(255, 210, 140, 0.0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Custom TSL San Diego Golden Coast Sky Dome:
 * Rich Southern California cerulean zenith -> crisp coastal blue -> warm golden horizon ->
 * soft low afternoon solar radiance -> delicate wispy cirrus clouds.
 */
export function createSkyDome(biome) {
  const uZenith = uniform(color(biome.sky.zenith));
  const uMid = uniform(color(biome.sky.mid));
  const uHorizon = uniform(color(biome.sky.horizon));
  const uSunColor = uniform(color(biome.sky.sunColor));
  const uSunDir = uniform(new THREE.Vector3(...biome.sky.sunDir).normalize());

  const mat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  mat.colorNode = Fn(() => {
    const dir = normalize(positionLocal);
    const y = clamp(dir.y, 0.0, 1.0);

    // Rich 3-stop Southern California coastal sky gradient
    const lowBlend = smoothstep(0.0, 0.22, y);
    const highBlend = smoothstep(0.14, 0.68, y);
    let col = mix(uHorizon, uMid, lowBlend);
    col = mix(col, uZenith, highBlend);

    // Subtle warm golden atmospheric glow near low ocean sun (no oversized flat circle!)
    const sunDot = clamp(dot(dir, uSunDir), 0.0, 1.0);
    const wideGlow = pow(sunDot, 4.5).mul(0.36);
    const midGlow = pow(sunDot, 22.0).mul(0.28);
    const sunCore = smoothstep(0.9982, 0.9997, sunDot).mul(0.95);
    col = col.add(uSunColor.mul(wideGlow.add(midGlow).add(sunCore)));

    // Delicate wispy coastal cirrus clouds projected cleanly across the sky dome
    const skyProj = dir.xz.div(dir.y.add(0.20));
    const cloudCoord1 = skyProj.mul(0.42).add(vec2(time.mul(0.0035), time.mul(0.007)));
    const cloudCoord2 = skyProj.mul(vec2(1.05, 0.28)).add(vec2(time.mul(-0.0025), time.mul(0.005)));

    const n1 = mx_fractal_noise_float(vec3(cloudCoord1.x, cloudCoord1.y, 1.7), 4, 2.05, 0.5);
    const n2 = mx_noise_float(vec3(cloudCoord2.x, cloudCoord2.y, 4.3));
    const wispy = smoothstep(0.06, 0.58, n1.mul(0.72).add(n2.mul(0.38)));
    const horizonFade = smoothstep(0.03, 0.16, y).mul(smoothstep(0.95, 0.30, y));
    const cloudAlpha = wispy.mul(horizonFade).mul(0.42);

    const cloudTint = mix(vec3(0.96, 0.98, 1.0), uSunColor, pow(sunDot, 2.2).mul(0.65));
    col = mix(col, cloudTint, cloudAlpha);

    return col;
  })();

  const geo = new THREE.SphereGeometry(760, 48, 32);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = -10;
  return { mesh, uniforms: { uZenith, uMid, uHorizon, uSunColor, uSunDir } };
}

/**
 * Custom TSL Pacific Ocean + Rolling Shoreline Surf Shader:
 * Rich San Diego turquoise nearshore -> deep Pacific slate-blue offshore ->
 * controlled Fresnel sky reflections -> golden sun glitter -> crisp white rolling surf!
 */
export function createPacificOcean(biome, uTravelZ) {
  const uSunDir = uniform(new THREE.Vector3(...biome.sky.sunDir).normalize());
  const uHorizon = uniform(color(biome.sky.horizon));
  const uSkyMid = uniform(color(biome.sky.mid));
  const uSunColor = uniform(color(biome.sky.sunColor));

  const mat = new THREE.MeshBasicNodeMaterial({
    fog: true,
  });

  mat.colorNode = Fn(() => {
    const wp = positionWorld;
    const seaX = wp.x;
    const seaZ = wp.z.sub(uTravelZ);

    // Multi-octave organic Pacific ocean swells & fine surface chop
    const p1 = vec3(seaX.mul(0.095), seaZ.mul(0.075), time.mul(0.32));
    const p2 = vec3(seaX.mul(0.28).add(time.mul(0.16)), seaZ.mul(0.22).sub(time.mul(0.11)), time.mul(0.50));
    const w1 = mx_noise_float(p1);
    const w2 = mx_noise_float(p2);
    const ripple = w1.mul(0.55).add(w2.mul(0.45));

    // Perturbed normal for subtle Fresnel & shimmering golden sun glitter
    const waterNormal = normalize(vec3(w1.mul(0.15).add(w2.mul(0.10)), float(1.0), w2.mul(0.14).sub(w1.mul(0.08))));
    const viewDir = normalize(cameraPosition.sub(wp));
    const ndv = clamp(dot(waterNormal, viewDir), 0.0, 1.0);
    const fresnel = pow(float(1.0).sub(ndv), 4.2);

    // Distinct San Diego turquoise coastal water transitioning cleanly to deep Pacific blue
    const shoreDist = clamp(seaX.sub(12.0).div(110.0), 0.0, 1.0);
    const shallowCol = color('#3b868e');
    const deepCol = color('#1e4c63');
    let waterCol = mix(shallowCol, deepCol, smoothstep(0.0, 0.72, shoreDist));

    // Subtle wave trough/crest shading so swells read clearly from the cabin
    waterCol = waterCol.mul(float(0.88).add(ripple.mul(0.22)));

    // Controlled sky reflection (keeps ocean richly blue-turquoise instead of washing white!)
    const skyRefl = mix(uSkyMid.mul(0.75), uHorizon.mul(0.82), pow(float(1.0).sub(ndv), 2.2));
    waterCol = mix(waterCol, skyRefl, clamp(fresnel.mul(0.52).add(0.08), 0.0, 0.62));

    // Crisp sparkling California sun path across ripples
    const halfVec = normalize(uSunDir.add(viewDir));
    const specTight = pow(clamp(dot(waterNormal, halfVec), 0.0, 1.0), 180.0).mul(1.1);
    const specBroad = pow(clamp(dot(waterNormal, halfVec), 0.0, 1.0), 28.0).mul(0.14);
    waterCol = waterCol.add(uSunColor.mul(specTight.add(specBroad)));

    // Crisp rolling parallel white surf bands breaking along the sandy cove (x = 13..52)
    const surfZone = float(1.0).sub(smoothstep(14.0, 56.0, seaX));
    const wavePhase = seaX.mul(0.46).add(time.mul(1.45)).add(w1.mul(1.6));
    const crest1 = smoothstep(0.66, 0.96, sin(wavePhase));
    const crest2 = smoothstep(0.74, 0.98, cos(wavePhase.mul(1.55).add(w2.mul(2.1))));
    const foamBreakup = smoothstep(-0.22, 0.48, mx_noise_float(vec3(seaX.mul(0.42), seaZ.mul(0.24), time.mul(0.18))));
    const beachWash = smoothstep(20.0, 13.5, seaX).mul(0.78);
    const totalFoam = clamp(
      crest1.mul(0.72).add(crest2.mul(0.45)).mul(foamBreakup).mul(surfZone).add(beachWash),
      0.0,
      0.90
    );

    const foamColor = color('#ecefe9');
    waterCol = mix(waterCol, foamColor, totalFoam);

    return waterCol;
  })();

  const geo = new THREE.PlaneGeometry(780, 960, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(400, -2.05, -400);
  return { mesh, uniforms: { uSunDir, uHorizon, uSkyMid, uSunColor } };
}

/**
 * Custom TSL Coastal Highway Asphalt Material:
 * Razor-sharp procedural lane markings (solid shoulders, dashed white lanes,
 * golden-yellow left median stripe), subtle aggregate grain, and sunlit sheen.
 */
export function createAsphaltMaterial(biome, uTravelZ) {
  const uSunDir = uniform(new THREE.Vector3(...biome.sky.sunDir).normalize());
  const uHorizon = uniform(color(biome.sky.horizon));
  const uWetness = uniform(float(0.16));

  const mat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.76,
    metalness: 0.04,
  });

  mat.colorNode = Fn(() => {
    const roadUV = uv();
    const u = roadUV.x;
    const dist = roadUV.y.mul(520.0).add(uTravelZ);

    const grain = mx_noise_float(vec3(u.mul(72.0), dist.mul(2.1), 0.5)).mul(0.035);
    const tireTrack = smoothstep(0.08, 0.0, abs(u.sub(0.32))).add(smoothstep(0.08, 0.0, abs(u.sub(0.68))));
    let base = color('#414045').add(vec3(grain)).sub(vec3(tireTrack.mul(0.038)));

    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const grazing = pow(clamp(float(1.0).sub(abs(viewDir.y)), 0.0, 1.0), 4.2);
    base = mix(base, uHorizon.mul(0.52), grazing.mul(uWetness.mul(0.6).add(0.10)));

    // Left solid yellow median line
    const yellowLine = smoothstep(0.012, 0.005, abs(u.sub(0.085)));
    base = mix(base, color('#e4b24d'), yellowLine.mul(0.92));

    // Right solid white shoulder line
    const rightEdge = smoothstep(0.012, 0.005, abs(u.sub(0.915)));
    base = mix(base, color('#e8e9e4'), rightEdge.mul(0.9));

    // Dashed white lane dividers
    const dashCycle = sin(dist.mul(0.5236));
    const dashMask = smoothstep(0.45, 0.52, dashCycle);
    const lane1 = smoothstep(0.010, 0.004, abs(u.sub(0.36))).mul(dashMask);
    const lane2 = smoothstep(0.010, 0.004, abs(u.sub(0.64))).mul(dashMask);
    base = mix(base, color('#e5e6e0'), clamp(lane1.add(lane2), 0.0, 1.0).mul(0.86));

    return base;
  })();

  return { mat, uniforms: { uSunDir, uHorizon, uWetness } };
}
