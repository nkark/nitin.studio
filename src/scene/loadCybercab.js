import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * Generate crisp procedural brushed-metal grain texture for the Cybercab dashboard wing.
 */
function createBrushedMetalTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#9b968e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Fine horizontal anisotropic brushed strokes
  for (let y = 0; y < canvas.height; y++) {
    const v = 132 + Math.floor((Math.random() - 0.5) * 32);
    ctx.fillStyle = `rgb(${v},${v - 2},${v - 6})`;
    ctx.fillRect(0, y, canvas.width, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generate fine matte Alcantara micro-grain texture for the A-pillars and door cards.
 */
function createAlcantaraTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = 34 + Math.floor(Math.random() * 16);
    img.data[i] = n;
    img.data[i + 1] = n + 2;
    img.data[i + 2] = n + 5;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Subtle panoramic glass sheen texture (faint luxury reflections along the upper glass canopy,
 * completely clear in the center driving sightline—inspired by concept-keyart-cybercab.png).
 */
function createWindshieldSheenTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Very delicate diagonal upper-glass reflection streaks
  const g = ctx.createLinearGradient(0, 0, 0, canvas.height);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 0.10)');
  g.addColorStop(0.35, 'rgba(255, 252, 245, 0.03)');
  g.addColorStop(0.7, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Faint curved top-canopy reflection arcs
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(140, 20);
  ctx.quadraticCurveTo(512, 115, 884, 20);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Load the Blender-authored Cybercab cabin GLB, upgrade materials with tactile PBR craft,
 * and expose exact ScreenQuad 3D-to-2D projection for our Retina HTML/CSS 21-inch UI.
 */
export async function loadCybercab(biome) {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync('/models/cybercab-cabin.glb');
  const cabinRoot = gltf.scene;
  cabinRoot.name = 'CybercabCabin';

  const brushedTex = createBrushedMetalTexture();
  const alcantaraTex = createAlcantaraTexture();
  const glassTex = createWindshieldSheenTexture();

  let ambientLedMat = null;
  let screenQuad = null;
  const displayMeshes = [];

  cabinRoot.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.frustumCulled = false;

    if (
      obj.name === 'DisplayChassis' ||
      obj.name === 'DisplayBezelFace' ||
      obj.name === 'DisplayMount' ||
      obj.name === 'ScreenQuad'
    ) {
      displayMeshes.push(obj);
    }

    if (obj.name.startsWith('APillar') || obj.name.startsWith('DoorPanel')) {
      obj.material = new THREE.MeshStandardMaterial({
        color: '#464a50',
        map: alcantaraTex,
        roughness: 0.88,
        metalness: 0.04,
      });
    } else if (obj.name === 'DashUpperCowl' || obj.name === 'CenterPedestal') {
      obj.material = new THREE.MeshStandardMaterial({
        color: '#34383e',
        map: alcantaraTex,
        roughness: 0.76,
        metalness: 0.06,
      });
    } else if (obj.name === 'DashLowerBody' || obj.name.startsWith('DoorHandle')) {
      obj.material = new THREE.MeshStandardMaterial({
        color: '#25282e',
        roughness: 0.70,
        metalness: 0.08,
      });
    } else if (obj.name.startsWith('FloorMat') || obj.name === 'FootwellFirewall' || obj.name === 'CenterFloorRail') {
      obj.material = new THREE.MeshStandardMaterial({
        color: '#24282f',
        map: alcantaraTex,
        roughness: 0.94,
        metalness: 0.01,
      });
    } else if (obj.name === 'CabinFloor') {
      obj.material = new THREE.MeshStandardMaterial({
        color: '#1b1e24',
        map: alcantaraTex,
        roughness: 0.94,
        metalness: 0.02,
      });
    } else if (obj.name === 'DashVentRecess') {
      obj.material = new THREE.MeshStandardMaterial({
        color: '#0b0c10',
        roughness: 0.95,
        metalness: 0.0,
      });
    } else if (obj.name === 'DashMetalTrim' || obj.name.startsWith('DoorArmrest')) {
      obj.material = new THREE.MeshStandardMaterial({
        color: '#cec7bc',
        map: brushedTex,
        roughness: 0.28,
        metalness: 0.68,
      });
    } else if (obj.name === 'DisplayChassis') {
      obj.material = new THREE.MeshStandardMaterial({
        color: '#14171d',
        roughness: 0.24,
        metalness: 0.58,
      });
    } else if (obj.name === 'DisplayBezelFace') {
      obj.material = new THREE.MeshStandardMaterial({
        color: '#06070a',
        roughness: 0.10,
        metalness: 0.10,
      });
    } else if (obj.name === 'AmbientLED') {
      ambientLedMat = new THREE.MeshStandardMaterial({
        color: biome.lights.ambientLed,
        emissive: new THREE.Color(biome.lights.ambientLed),
        emissiveIntensity: biome.lights.ambientLedIntensity,
        roughness: 0.2,
      });
      obj.material = ambientLedMat;
    } else if (obj.name === 'WindshieldGlass') {
      obj.material = new THREE.MeshBasicMaterial({
        map: glassTex,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      obj.renderOrder = 5;
    } else if (obj.name === 'ScreenQuad') {
      screenQuad = obj;
      // Dark OLED backing behind our pixel-locked Retina UI overlay
      obj.material = new THREE.MeshBasicMaterial({
        color: '#0b0e13',
      });
    }
  });

  // Extract ScreenQuad's exact 4 local corners in world-aligned order: TL, TR, BR, BL
  const screenCornersLocal = [];
  if (screenQuad) {
    const posAttr = screenQuad.geometry.attributes.position;
    const pts = [];
    for (let i = 0; i < posAttr.count; i++) {
      pts.push(new THREE.Vector3().fromBufferAttribute(posAttr, i));
    }
    // Sort: top 2 have highest Y, bottom 2 have lowest Y
    pts.sort((a, b) => b.y - a.y);
    const topTwo = pts.slice(0, 2).sort((a, b) => a.x - b.x);
    const botTwo = pts.slice(2, 4).sort((a, b) => a.x - b.x);
    screenCornersLocal.push(topTwo[0], topTwo[1], botTwo[1], botTwo[0]); // TL, TR, BR, BL
  }

  const tmpVec = new THREE.Vector3();

  /**
   * Project the 3D ScreenQuad corners into exact viewport CSS pixels so our live HTML/CSS
   * UI aligns flush inside the physical 3D Cybercab bezel every single frame.
   */
  function projectScreenRect(camera, width, height) {
    if (!screenQuad || screenCornersLocal.length !== 4) return null;
    screenQuad.updateWorldMatrix(true, false);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const c of screenCornersLocal) {
      tmpVec.copy(c).applyMatrix4(screenQuad.matrixWorld).project(camera);
      const sx = (tmpVec.x * 0.5 + 0.5) * width;
      const sy = (-tmpVec.y * 0.5 + 0.5) * height;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }

    return {
      left: minX,
      top: minY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    };
  }

  function setDisplayVisible(visible) {
    for (const m of displayMeshes) {
      m.visible = visible;
    }
  }

  return {
    cabinRoot,
    ambientLedMat,
    screenQuad,
    projectScreenRect,
    setDisplayVisible,
  };
}
