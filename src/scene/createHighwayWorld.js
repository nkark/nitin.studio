import * as THREE from 'three/webgpu';
import {
  Fn,
  clamp,
  color,
  float,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  normalWorld,
  positionWorld,
  smoothstep,
  vec3,
} from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createAsphaltMaterial } from './createSkyAndOcean.js';
import { EXITS } from '../biomes/biomes.js';

const SEGMENT_LENGTH = 160;
const NUM_SEGMENTS = 4; // 640m visible seamless looping corridor
const TOTAL_LOOP = SEGMENT_LENGTH * NUM_SEGMENTS;

/**
 * Compute gentle scenic coastal highway curve offset X(z) for a given z ahead of car.
 * Note: z is negative forward in Three.js (-z = distance ahead).
 */
export function roadCurveX(z) {
  const dist = Math.max(0, -z);
  // Subtle sweeping California coastal curve matching the key art
  return Math.sin(dist * 0.0042) * 5.2 + Math.pow(Math.min(dist, 280) / 280, 2.2) * 14.0;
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
 * Custom TSL San Diego Sandstone Coastal Cliff material:
 * Crisp stratified Torrey Pines golden sandstone ledges + deep eroded crevices +
 * olive/sage Southern California coastal chaparral capping the upper ridges!
 */
function createSandstoneCliffMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.90,
    metalness: 0.0,
  });

  mat.colorNode = Fn(() => {
    const wp = positionWorld;
    const nw = normalWorld;

    // Crisp horizontal sedimentary sandstone layers + fine vertical erosion gullies
    const warp = mx_noise_float(vec3(wp.x.mul(0.08), wp.y.mul(0.11), wp.z.mul(0.08))).mul(1.6);
    const strata = mx_fractal_noise_float(vec3(wp.x.mul(0.05), wp.y.mul(0.85).add(warp), wp.z.mul(0.05)), 4, 2.15, 0.55);
    const gully = mx_fractal_noise_float(vec3(wp.x.mul(0.28), wp.y.mul(0.16), wp.z.mul(0.28)), 3, 2.0, 0.5);
    const micro = mx_noise_float(vec3(wp.x.mul(0.95), wp.y.mul(1.4), wp.z.mul(0.95))).mul(0.09);

    const sandstoneBright = color('#e2b16e');
    const sandstoneWarm = color('#c48849');
    const sandstoneDeep = color('#6a472c');

    let rock = mix(sandstoneWarm, sandstoneBright, smoothstep(-0.08, 0.42, strata));
    rock = mix(sandstoneDeep, rock, smoothstep(-0.55, 0.05, strata.add(gully.mul(0.45))));
    rock = rock.add(vec3(micro));

    // Coastal chaparral sage & olive scrub on flatter cliff crowns and upper benches
    const upness = clamp(nw.y, 0.0, 1.0);
    const vegNoise = mx_fractal_noise_float(vec3(wp.x.mul(0.18), wp.y.mul(0.18), wp.z.mul(0.18)), 3, 2.0, 0.5);
    const vegMask = smoothstep(0.60, 0.80, upness.add(vegNoise.mul(0.22))).mul(smoothstep(2.0, 5.2, wp.y));
    const vegDark = color('#334525');
    const vegWarm = color('#576838');
    const vegCol = mix(vegDark, vegWarm, smoothstep(-0.25, 0.45, vegNoise));

    return mix(rock, vegCol, vegMask);
  })();

  return mat;
}

function sampleCliffHeight(lx, lz, length, seedOffset) {
  const width = 56;
  const u = clamp01((width * 0.5 - lx) / width);
  const theta = ((lz + length * 0.5) / length) * Math.PI * 2;
  const wave1 = Math.sin(theta * 2 + seedOffset) * 0.55 + Math.cos(theta * 3 - seedOffset) * 0.35;
  const wave2 = Math.sin(theta * 6 + lx * 0.24) * 0.45 + Math.cos(theta * 5 - lx * 0.16) * 0.38;
  const crag = Math.sin(theta * 11 + lx * 0.48) * 0.55;

  const lowerCliff = smoothstep01(0.03, 0.24, u);
  const midTerrace = smoothstep01(0.24, 0.52, u);
  const upperRidge = smoothstep01(0.52, 1.0, u);
  const height =
    lowerCliff * (7.2 + 2.4 * wave1 + 1.1 * crag) +
    midTerrace * (5.0 + 2.2 * wave2) +
    upperRidge * (4.2 + 2.4 * Math.sin(theta + 1.1));

  return u < 0.032 ? -1.4 : height - 0.5;
}

/**
 * Build a sculpted craggy San Diego sandstone bluff mesh for one tiling road segment.
 */
function buildCliffGeometry(length, seedOffset = 0) {
  const segX = 28;
  const segZ = 54;
  const width = 56;
  const geo = new THREE.PlaneGeometry(width, length, segX, segZ);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i); // -28..+28
    const lz = pos.getZ(i); // -length/2..+length/2
    pos.setY(i, sampleCliffHeight(lx, lz, length, seedOffset));
  }
  geo.computeVertexNormals();
  return geo;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}
function smoothstep01(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Build one sleek architectural overhead highway gantry (matches nb3-masked-1.5x.png).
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
      group.add(col);
    }
    // Concrete footing plinth
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.9, 1.1), steelMat);
    base.position.set(sx, 0.1, 0);
    group.add(base);
  }

  // Twin sleek horizontal steel truss beams across the highway
  const beamGeo = new THREE.CylinderGeometry(0.11, 0.11, spanHalf * 2 + 0.5, 10);
  beamGeo.rotateZ(Math.PI / 2);
  for (const by of [height - 0.55, height - 1.55]) {
    const beam = new THREE.Mesh(beamGeo, steelMat);
    beam.position.set(0, by, 0);
    group.add(beam);
  }

  // Subtle vertical truss struts along left/right open spans
  const strutGeo = new THREE.CylinderGeometry(0.045, 0.045, 1.0, 6);
  for (const sx of [-7.8, -6.2, 6.2, 7.8]) {
    const strut = new THREE.Mesh(strutGeo, steelMat);
    strut.position.set(sx, height - 1.05, 0);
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
  signBox.userData = { exit: exitData };
  group.add(signBox);

  return group;
}

/**
 * Create the complete looping San Diego Golden Coast highway corridor.
 */
export async function createHighwayWorld(biome, uTravelZ) {
  const root = new THREE.Group();
  root.name = 'GoldenCoastWorld';

  const { mat: asphaltMat, uniforms: asphaltUniforms } = createAsphaltMaterial(biome, uTravelZ);
  const cliffMat = createSandstoneCliffMaterial();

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
  const boulderMat = new THREE.MeshStandardMaterial({
    color: '#7a736b',
    roughness: 0.92,
    metalness: 0.02,
  });
  const gantrySteelMat = new THREE.MeshStandardMaterial({
    color: '#7f878f',
    roughness: 0.42,
    metalness: 0.68,
  });

  // 1. Continuous curved highway ribbon (stationary in world, UV scrolls via uTravelZ!)
  const roadLen = 520;
  const roadWidth = 17.6;
  const roadGeo = new THREE.PlaneGeometry(roadWidth, roadLen, 12, 110);
  roadGeo.rotateX(-Math.PI / 2);
  const rPos = roadGeo.attributes.position;
  for (let i = 0; i < rPos.count; i++) {
    const z = rPos.getZ(i) - roadLen * 0.44;
    rPos.setZ(i, z);
    rPos.setX(i, rPos.getX(i) + roadCurveX(z));
  }
  roadGeo.computeVertexNormals();
  const roadMesh = new THREE.Mesh(roadGeo, asphaltMat);
  roadMesh.position.y = 0;
  root.add(roadMesh);

  // 2. Continuous curved left concrete jersey barrier & right ocean-edge W-beam guardrail
  function buildCurvedStrip(offsetX, width, height, yCenter, mat) {
    const g = new THREE.BoxGeometry(width, height, roadLen, 1, 1, 90);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i) - roadLen * 0.44;
      p.setZ(i, z);
      p.setX(i, p.getX(i) + offsetX + roadCurveX(z));
    }
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.position.y = yCenter;
    return m;
  }

  // Left concrete median barrier + outer service shoulder + brushed-steel left guardrail (visible through left window!)
  root.add(buildCurvedStrip(-9.15, 0.55, 0.92, 0.46, concreteMat));
  root.add(buildCurvedStrip(-15.5, 7.2, 0.14, -0.08, concreteMat));
  root.add(buildCurvedStrip(-11.4, 0.16, 0.36, 0.72, guardrailMat));
  // Right metallic coastal guardrail rail
  root.add(buildCurvedStrip(9.15, 0.14, 0.34, 0.68, guardrailMat));
  // Right sandy coastal embankment sloping gently down to the surf
  const beachGeo = new THREE.PlaneGeometry(24, roadLen, 6, 80);
  beachGeo.rotateX(-Math.PI / 2);
  const bPos = beachGeo.attributes.position;
  for (let i = 0; i < bPos.count; i++) {
    const lx = bPos.getX(i); // -12..+12
    const z = bPos.getZ(i) - roadLen * 0.44;
    const t = (lx + 12) / 24; // 0 at road edge -> 1 into ocean
    bPos.setZ(i, z);
    bPos.setX(i, 9.0 + t * 24.0 + roadCurveX(z));
    bPos.setY(i, -0.15 - t * 3.8);
  }
  beachGeo.computeVertexNormals();
  root.add(new THREE.Mesh(beachGeo, sandMat));

  // 3. Load Blender Golden Coast props (PalmTreeA, PalmTreeB, TrafficCar)
  const loader = new GLTFLoader();
  let palmA = null;
  let palmB = null;
  let trafficTemplate = null;
  try {
    const gltf = await loader.loadAsync('/models/golden-coast-props.glb');
    palmA = gltf.scene.getObjectByName('PalmTreeA');
    palmB = gltf.scene.getObjectByName('PalmTreeB');
    trafficTemplate = gltf.scene.getObjectByName('TrafficCar');
    if (palmA) palmA.position.set(0, 0, 0);
    if (palmB) palmB.position.set(0, 0, 0);
    if (trafficTemplate) trafficTemplate.position.set(0, 0, 0);
  } catch (err) {
    console.warn('Could not load golden-coast-props.glb, continuing without props:', err);
  }

  // 4. Streaming scenic segments (cliffs, palms, guardrail posts, coastal rocks)
  const segments = [];
  const postGeo = new THREE.BoxGeometry(0.14, 0.9, 0.14);
  const rockGeo = new THREE.DodecahedronGeometry(1.0, 1);

  for (let s = 0; s < NUM_SEGMENTS; s++) {
    const segGroup = new THREE.Group();
    const baseZ = -s * SEGMENT_LENGTH - SEGMENT_LENGTH * 0.45;
    segGroup.userData = { baseZ, zOffset: baseZ };

    // Left San Diego golden sandstone bluff
    const cliffMesh = new THREE.Mesh(buildCliffGeometry(SEGMENT_LENGTH + 4, s * 1.7), cliffMat);
    cliffMesh.position.set(-39.5, 0, 0);
    segGroup.add(cliffMesh);

    // Right guardrail posts every 8m + left shoulder guardrail posts
    for (let pz = -SEGMENT_LENGTH / 2; pz < SEGMENT_LENGTH / 2; pz += 8) {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(9.28, 0.42, pz);
      segGroup.add(post);

      const postL = new THREE.Mesh(postGeo, postMat);
      postL.position.set(-11.55, 0.44, pz);
      segGroup.add(postL);
    }

    // Coastal boulders along the right rocky embankment
    for (let r = 0; r < 10; r++) {
      const rz = -SEGMENT_LENGTH / 2 + r * 16 + ((s * 7 + r * 13) % 9);
      const rock = new THREE.Mesh(rockGeo, boulderMat);
      const sc = 0.65 + ((r * 37 + s * 11) % 10) * 0.11;
      rock.scale.set(sc * 1.35, sc * 0.72, sc * 1.15);
      rock.rotation.set(r * 0.7, s * 1.1 + r, r * 0.4);
      rock.position.set(11.4 + (r % 3) * 1.6, -1.05 - (r % 3) * 0.35, rz);
      segGroup.add(rock);
    }

    // California Fan Palms planted cleanly into the exact local bluff height (zero floating!)
    if (palmA && palmB) {
      const palmPlacements = [
        { x: -17.2, z: -56, scale: 1.05, rot: 0.4, type: 'A' },
        { x: -21.0, z: -48, scale: 1.18, rot: 1.9, type: 'B' },
        { x: -24.5, z: -22, scale: 0.96, rot: 3.1, type: 'A' },
        { x: -18.0, z: 6, scale: 1.12, rot: 2.3, type: 'B' },
        { x: -22.5, z: 32, scale: 1.02, rot: 0.9, type: 'A' },
        { x: -19.2, z: 58, scale: 0.92, rot: 4.2, type: 'B' },
      ];
      for (const p of palmPlacements) {
        const clone = (p.type === 'A' ? palmA : palmB).clone(true);
        const cliffLocalX = p.x - -39.5; // cliffMesh is centered at x = -39.5
        const groundY = sampleCliffHeight(cliffLocalX, p.z, SEGMENT_LENGTH + 4, s * 1.7);
        clone.position.set(p.x, groundY - 0.85, p.z); // root trunk firmly inside sandstone bluff
        clone.rotation.y = p.rot + s * 0.8;
        clone.scale.setScalar(p.scale);
        segGroup.add(clone);
      }
    }

    root.add(segGroup);
    segments.push(segGroup);
  }

  // 5. Distant iconic La Jolla / San Diego coastal headland silhouette on the right-center horizon
  const headlandGeo = new THREE.PlaneGeometry(140, 260, 14, 18);
  headlandGeo.rotateX(-Math.PI / 2);
  const hPos = headlandGeo.attributes.position;
  for (let i = 0; i < hPos.count; i++) {
    const hx = hPos.getX(i); // -70..+70
    const hz = hPos.getZ(i);
    const nx = (hx + 70) / 140; // 0 inland -> 1 point jutting into ocean
    const nz = (hz + 130) / 260;
    const ridge = Math.sin(nz * Math.PI) * (1.0 - Math.pow(nx, 1.4));
    const h = Math.max(-4, ridge * 24.0 + Math.sin(hz * 0.05) * 2.5 - 2.0);
    hPos.setY(i, h);
  }
  headlandGeo.computeVertexNormals();
  const headlandMat = new THREE.MeshStandardMaterial({
    color: '#9aa7a8',
    roughness: 0.96,
    metalness: 0.0,
  });
  const headland = new THREE.Mesh(headlandGeo, headlandMat);
  headland.position.set(-14, -1.5, -365);
  root.add(headland);

  // 6. Hero Overhead Highway Gantries!
  // Place EXIT 01 · SUNLAND at z = -66m right at launch so it frames EXACTLY like nb3-masked-1.5x.png!
  const gantryLoop = 380;
  const gantries = EXITS.map((exitData, idx) => {
    const mesh = buildGantry(exitData, gantrySteelMat);
    const initialZ = idx === 0 ? -68 : -68 - gantryLoop * 0.5;
    mesh.userData.loopZ = initialZ;
    mesh.position.set(roadCurveX(initialZ), 0, initialZ);
    root.add(mesh);
    return mesh;
  });

  // 7. Subtle distant cruising traffic cars for ambient highway life
  const trafficCars = [];
  if (trafficTemplate) {
    const carConfigs = [
      { laneX: -2.4, z: -92, speedFactor: 0.72 },
      { laneX: 2.8, z: -158, speedFactor: 0.85 },
      { laneX: -5.6, z: -210, speedFactor: 0.62 },
    ];
    for (const cfg of carConfigs) {
      const car = trafficTemplate.clone(true);
      car.userData = { ...cfg };
      car.position.set(cfg.laneX + roadCurveX(cfg.z), 0, cfg.z);
      root.add(car);
      trafficCars.push(car);
    }
  }

  /**
   * Per-frame highway streaming update.
   */
  function update(dt, speed, elapsed) {
    // Advance looping terrain + palms seamlessly
    for (const seg of segments) {
      seg.userData.zOffset += speed * dt;
      if (seg.userData.zOffset > SEGMENT_LENGTH * 0.75) {
        seg.userData.zOffset -= TOTAL_LOOP;
      }
      const z = seg.userData.zOffset;
      seg.position.set(roadCurveX(z), 0, z);
    }

    // Advance overhead highway gantries smoothly & track whichever exit is closest ahead
    let activeExit = EXITS[0];
    let nearestDist = Infinity;
    for (const g of gantries) {
      g.userData.loopZ += speed * dt;
      if (g.userData.loopZ > 18) {
        g.userData.loopZ -= gantryLoop;
      }
      const z = g.userData.loopZ;
      g.position.set(roadCurveX(z), 0, z);
      // Slight gentle curve heading alignment
      const dx = roadCurveX(z - 4) - roadCurveX(z + 4);
      g.rotation.y = Math.atan2(-dx, 8);

      if (z < -6 && -z < nearestDist) {
        nearestDist = -z;
        activeExit = g.userData.exit;
      }
    }

    // Glide ambient traffic cars gently relative to our Cybercab
    for (const car of trafficCars) {
      car.userData.z += speed * (1.0 - car.userData.speedFactor) * dt;
      if (car.userData.z > 14) {
        car.userData.z = -240 - Math.random() * 60;
      }
      const cz = car.userData.z;
      car.position.set(car.userData.laneX + roadCurveX(cz), 0.02, cz);
      const dx = roadCurveX(cz - 4) - roadCurveX(cz + 4);
      car.rotation.y = Math.atan2(dx, -8);
    }

    // Subtle California ocean breeze sway on palm crowns
    const breeze = Math.sin(elapsed * 1.15) * 0.015;
    for (const seg of segments) {
      for (const child of seg.children) {
        if (child.name && child.name.startsWith('PalmTree')) {
          child.rotation.z = breeze;
        }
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
