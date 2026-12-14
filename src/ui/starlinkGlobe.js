import { feature, mesh } from 'topojson-client';
import landAtlas from 'world-atlas/land-110m.json';
import countriesAtlas from 'world-atlas/countries-110m.json';

/**
 * High-Fidelity Interactive 3D SpaceX / Starlink-Inspired Orbital Globe.
 * - Real Natural Earth 110m vector land & country geometry (world-atlas + topojson-client)
 * - Clean 3D half-space horizon clipping (z >= 0) for razor-sharp coastlines with zero wrap artifacts
 * - Subtle Starlink micro-dot landmass overlay + soft atmospheric Fresnel halo
 * - Drag-to-rotate with smooth inertia
 * - Silent elevated golden orbital arcs tracing the full journey (zero text labels):
 *     Kathmandu -> Greensboro -> East Northport -> Chandler -> San Francisco -> Scottsdale
 */
export function createStarlinkGlobe(canvas, { onTap } = {}) {
  const ctx = canvas.getContext('2d');
  const DEG = Math.PI / 180;

  function latLonToVec3(latDeg, lonDeg) {
    const lat = latDeg * DEG;
    const lon = lonDeg * DEG;
    const cl = Math.cos(lat);
    return [cl * Math.sin(lon), Math.sin(lat), cl * Math.cos(lon)];
  }

  // Extract real Natural Earth land polygon rings as 3D unit-sphere vectors
  const landGeo = feature(landAtlas, landAtlas.objects.land);
  const LAND_RINGS = [];
  function pushPolygon(coords) {
    for (const ring of coords) {
      if (ring.length < 4) continue;
      LAND_RINGS.push(ring.map(([lon, lat]) => latLonToVec3(lat, lon)));
    }
  }
  const landFeatures = landGeo.type === 'FeatureCollection' ? landGeo.features : [landGeo];
  for (const f of landFeatures) {
    const geom = f.geometry;
    if (!geom) continue;
    if (geom.type === 'Polygon') pushPolygon(geom.coordinates);
    else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates) pushPolygon(poly);
    }
  }

  // Extract subtle internal country borders (shared arcs only, no double-drawing!)
  const bordersGeo = mesh(countriesAtlas, countriesAtlas.objects.countries, (a, b) => a !== b);
  const BORDER_LINES = [];
  if (bordersGeo.type === 'MultiLineString') {
    for (const line of bordersGeo.coordinates) {
      if (line.length >= 2) {
        BORDER_LINES.push(line.map(([lon, lat]) => latLonToVec3(lat, lon)));
      }
    }
  }

  // Silent life journey waypoints (NO text labels shown on globe):
  // Kathmandu -> Greensboro, NC -> East Northport, NY -> Chandler, AZ -> San Francisco, CA -> Scottsdale, AZ
  const STOPS = [
    { lat: 27.72, lon: 85.32, weight: 0.9 },
    { lat: 36.07, lon: -79.79, weight: 0.72 },
    { lat: 40.88, lon: -73.32, weight: 0.72 },
    { lat: 33.31, lon: -111.84, weight: 1.25 },
    { lat: 37.77, lon: -122.42, weight: 0.85 },
    { lat: 33.49, lon: -111.93, weight: 1.15, current: true },
  ];

  // Elevated 3D great-circle orbital arcs between consecutive stops
  const ARCS = [];
  for (let i = 0; i < STOPS.length - 1; i++) {
    const a = latLonToVec3(STOPS[i].lat, STOPS[i].lon);
    const b = latLonToVec3(STOPS[i + 1].lat, STOPS[i + 1].lon);
    const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    const omega = Math.acos(dot);
    const sinO = Math.sin(omega) || 1;
    const archPeak = Math.min(0.22, 0.04 + omega * 0.095);
    const steps = omega > 1.2 ? 48 : 22;
    const pts = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      let vx, vy, vz;
      if (omega < 0.001) {
        vx = a[0]; vy = a[1]; vz = a[2];
      } else {
        const w0 = Math.sin((1 - t) * omega) / sinO;
        const w1 = Math.sin(t * omega) / sinO;
        vx = a[0] * w0 + b[0] * w1;
        vy = a[1] * w0 + b[1] * w1;
        vz = a[2] * w0 + b[2] * w1;
      }
      const alt = 1.0 + Math.sin(t * Math.PI) * archPeak;
      pts.push([vx * alt, vy * alt, vz * alt]);
    }
    ARCS.push({ pts });
  }

  const STOP_VECS = STOPS.map((s) => ({ ...s, v: latLonToVec3(s.lat, s.lon) }));

  // Subtle Starlink dot pattern (cached offscreen pattern clipped cleanly inside real landmasses!)
  const dotTile = document.createElement('canvas');
  dotTile.width = 6;
  dotTile.height = 6;
  const dtCtx = dotTile.getContext('2d');
  dtCtx.fillStyle = 'rgba(195, 222, 245, 0.24)';
  dtCtx.fillRect(1, 1, 1.4, 1.4);
  const dotPattern = ctx.createPattern(dotTile, 'repeat');

  // Interactive rotation state (starts focused cleanly over North America)
  let rotLon = -96 * DEG;
  let rotLat = 29 * DEG;
  let velLon = 0;
  let velLat = 0;
  let dragging = false;
  let dragMoved = false;
  let lastX = 0;
  let lastY = 0;
  let idleTime = 0;

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    dragMoved = false;
    lastX = e.clientX;
    lastY = e.clientY;
    velLon = 0;
    velLat = 0;
    canvas.setPointerCapture?.(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (Math.hypot(dx, dy) > 4) dragMoved = true;
    lastX = e.clientX;
    lastY = e.clientY;
    const sens = 0.0085;
    rotLon -= dx * sens;
    rotLat = Math.max(-68 * DEG, Math.min(72 * DEG, rotLat + dy * sens));
    velLon = -dx * sens * 0.65;
    velLat = dy * sens * 0.5;
    idleTime = 0;
  });

  function endDrag(e) {
    if (!dragging) return;
    dragging = false;
    canvas.releasePointerCapture?.(e.pointerId);
    if (!dragMoved) onTap?.();
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  function rotatePoint(v, cosLon, sinLon, cosLat, sinLat) {
    const x1 = v[0] * cosLon - v[2] * sinLon;
    const y1 = v[1];
    const z1 = v[0] * sinLon + v[2] * cosLon;
    const y2 = y1 * cosLat - z1 * sinLat;
    const z2 = y1 * sinLat + z1 * cosLat;
    return [x1, y2, z2];
  }

  /**
   * Sutherland-Hodgman 3D half-space clip against z >= 0 so real Natural Earth
   * land polygons wrap cleanly around the globe limb with ZERO stray lines.
   */
  function clipRingToFrontHemisphere(ring3D) {
    const out = [];
    const n = ring3D.length;
    if (n === 0) return out;
    let prev = ring3D[n - 1];
    let prevIn = prev[2] >= 0;

    for (let i = 0; i < n; i++) {
      const curr = ring3D[i];
      const currIn = curr[2] >= 0;

      if (currIn !== prevIn) {
        const t = prev[2] / (prev[2] - curr[2]);
        let ix = prev[0] + t * (curr[0] - prev[0]);
        let iy = prev[1] + t * (curr[1] - prev[1]);
        const len = Math.hypot(ix, iy) || 1;
        out.push([ix / len, iy / len, 0]);
      }
      if (currIn) {
        out.push(curr);
      }
      prev = curr;
      prevIn = currIn;
    }
    return out;
  }

  function resizeIfNeeded() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(10, Math.round(rect.width * dpr));
    const h = Math.max(10, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return { w, h, dpr };
  }

  let lastFrameTime = performance.now();

  function draw(elapsed) {
    const now = performance.now();
    const dt = Math.min((now - lastFrameTime) / 1000, 0.05);
    lastFrameTime = now;

    if (!dragging) {
      rotLon += velLon;
      rotLat = Math.max(-68 * DEG, Math.min(72 * DEG, rotLat + velLat));
      velLon *= Math.exp(-dt * 4.5);
      velLat *= Math.exp(-dt * 4.5);
      idleTime += dt;
      if (idleTime > 2.2) {
        rotLon += dt * 0.05;
      }
    }

    const { w, h, dpr } = resizeIfNeeded();
    ctx.clearRect(0, 0, w, h);

    // 1. Deep SpaceX obsidian backdrop
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.58, w * 0.05, w * 0.5, h * 0.56, w * 0.85);
    bg.addColorStop(0, '#101925');
    bg.addColorStop(0.65, '#0b111a');
    bg.addColorStop(1, '#070b11');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Positioned cleanly below the top EV cluster so high orbital arcs never overlap PRND!
    const cx = w * 0.50;
    const cy = h * 0.605;
    const R = Math.min(w * 0.39, h * 0.345);

    const cosLon = Math.cos(rotLon);
    const sinLon = Math.sin(rotLon);
    const cosLat = Math.cos(rotLat);
    const sinLat = Math.sin(rotLat);

    // 2. Outer atmospheric Fresnel glow
    const atmo = ctx.createRadialGradient(cx, cy, R * 0.86, cx, cy, R * 1.18);
    atmo.addColorStop(0, 'rgba(105, 165, 224, 0.22)');
    atmo.addColorStop(0.45, 'rgba(240, 201, 122, 0.06)');
    atmo.addColorStop(1, 'rgba(10, 16, 24, 0)');
    ctx.fillStyle = atmo;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.18, 0, Math.PI * 2);
    ctx.fill();

    // 3. Dark obsidian ocean sphere
    const sphereGrad = ctx.createRadialGradient(cx - R * 0.32, cy - R * 0.28, R * 0.08, cx, cy, R);
    sphereGrad.addColorStop(0, '#162436');
    sphereGrad.addColorStop(0.58, '#0d1622');
    sphereGrad.addColorStop(0.90, '#080f18');
    sphereGrad.addColorStop(1, '#0b1521');
    ctx.fillStyle = sphereGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    // 4. Clipped interior: graticule + crisp Natural Earth landmasses + Starlink dot fill + subtle country borders
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();

    // Subtle lat/lon graticule
    ctx.strokeStyle = 'rgba(150, 188, 222, 0.065)';
    ctx.lineWidth = 0.75 * dpr;
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath();
      let started = false;
      for (let lon = -180; lon <= 180; lon += 6) {
        const [rx, ry, rz] = rotatePoint(latLonToVec3(lat, lon), cosLon, sinLon, cosLat, sinLat);
        if (rz > 0) {
          const px = cx + rx * R;
          const py = cy - ry * R;
          if (!started) { ctx.moveTo(px, py); started = true; }
          else ctx.lineTo(px, py);
        } else {
          started = false;
        }
      }
      ctx.stroke();
    }
    for (let lon = -180; lon < 180; lon += 30) {
      ctx.beginPath();
      let started = false;
      for (let lat = -84; lat <= 84; lat += 6) {
        const [rx, ry, rz] = rotatePoint(latLonToVec3(lat, lon), cosLon, sinLon, cosLat, sinLat);
        if (rz > 0) {
          const px = cx + rx * R;
          const py = cy - ry * R;
          if (!started) { ctx.moveTo(px, py); started = true; }
          else ctx.lineTo(px, py);
        } else {
          started = false;
        }
      }
      ctx.stroke();
    }

    // Build single crisp combined path for all visible Natural Earth land polygons
    ctx.beginPath();
    const visibleCoastSegments = [];
    for (let rIdx = 0; rIdx < LAND_RINGS.length; rIdx++) {
      const ring = LAND_RINGS[rIdx];
      const rotated = new Array(ring.length);
      let anyFront = false;
      for (let i = 0; i < ring.length; i++) {
        const p = rotatePoint(ring[i], cosLon, sinLon, cosLat, sinLat);
        rotated[i] = p;
        if (p[2] > 0) anyFront = true;
      }
      if (!anyFront) continue;

      const clipped = clipRingToFrontHemisphere(rotated);
      if (clipped.length < 3) continue;

      ctx.moveTo(cx + clipped[0][0] * R, cy - clipped[0][1] * R);
      for (let i = 1; i < clipped.length; i++) {
        ctx.lineTo(cx + clipped[i][0] * R, cy - clipped[i][1] * R);
      }
      ctx.closePath();
      visibleCoastSegments.push(rotated);
    }

    // Sleek dark-slate landmass fill + delicate Starlink micro-dot pattern inside!
    ctx.fillStyle = 'rgba(34, 50, 68, 0.78)';
    ctx.fill();
    if (dotPattern) {
      ctx.fillStyle = dotPattern;
      ctx.fill();
    }

    // Razor-sharp Natural Earth coastline strokes (front hemisphere only, never across limb)
    ctx.beginPath();
    for (const rotated of visibleCoastSegments) {
      let drawing = false;
      for (let i = 0; i < rotated.length; i++) {
        const p = rotated[i];
        if (p[2] > 0.005) {
          const px = cx + p[0] * R;
          const py = cy - p[1] * R;
          if (!drawing) { ctx.moveTo(px, py); drawing = true; }
          else ctx.lineTo(px, py);
        } else {
          drawing = false;
        }
      }
    }
    ctx.strokeStyle = 'rgba(168, 204, 236, 0.42)';
    ctx.lineWidth = 0.85 * dpr;
    ctx.stroke();

    // Ultra-faint internal country borders for crisp geopolitical fidelity
    ctx.beginPath();
    for (let bIdx = 0; bIdx < BORDER_LINES.length; bIdx++) {
      const line = BORDER_LINES[bIdx];
      let drawing = false;
      for (let i = 0; i < line.length; i++) {
        const [rx, ry, rz] = rotatePoint(line[i], cosLon, sinLon, cosLat, sinLat);
        if (rz > 0.02) {
          const px = cx + rx * R;
          const py = cy - ry * R;
          if (!drawing) { ctx.moveTo(px, py); drawing = true; }
          else ctx.lineTo(px, py);
        } else {
          drawing = false;
        }
      }
    }
    ctx.strokeStyle = 'rgba(155, 192, 224, 0.14)';
    ctx.lineWidth = 0.65 * dpr;
    ctx.stroke();

    // Subtle spherical limb vignette for true 3D depth
    const limbShade = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.25, R * 0.35, cx, cy, R);
    limbShade.addColorStop(0, 'rgba(0, 0, 0, 0)');
    limbShade.addColorStop(0.78, 'rgba(5, 10, 18, 0.14)');
    limbShade.addColorStop(1, 'rgba(4, 9, 16, 0.52)');
    ctx.fillStyle = limbShade;
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

    ctx.restore();

    // Crisp outer rim ring
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(158, 200, 238, 0.28)';
    ctx.lineWidth = 1.0 * dpr;
    ctx.stroke();

    // 5. Elevated 3D SpaceX / Starlink Golden Orbital Arcs
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let aIdx = 0; aIdx < ARCS.length; aIdx++) {
      const { pts } = ARCS[aIdx];
      const visible = [];
      for (let i = 0; i < pts.length; i++) {
        const [rx, ry, rz] = rotatePoint(pts[i], cosLon, sinLon, cosLat, sinLat);
        const rad2D = Math.hypot(rx, ry);
        const isVisible = rz > -0.04 || rad2D > 1.005;
        visible.push(isVisible ? [cx + rx * R, cy - ry * R] : null);
      }

      ctx.beginPath();
      let drawing = false;
      for (const p of visible) {
        if (p) {
          if (!drawing) { ctx.moveTo(p[0], p[1]); drawing = true; }
          else ctx.lineTo(p[0], p[1]);
        } else {
          drawing = false;
        }
      }
      ctx.strokeStyle = 'rgba(244, 198, 114, 0.26)';
      ctx.lineWidth = 5.0 * dpr;
      ctx.stroke();

      ctx.strokeStyle = '#f5cf80';
      ctx.lineWidth = 1.7 * dpr;
      ctx.stroke();

      // Gliding telemetry pulse along each arc
      const pulsePhase = ((elapsed * 0.24 - aIdx * 0.19) % 1 + 1) % 1;
      const pIdx = Math.min(visible.length - 1, Math.floor(pulsePhase * visible.length));
      const pulsePt = visible[pIdx];
      if (pulsePt) {
        const pg = ctx.createRadialGradient(pulsePt[0], pulsePt[1], 0.5 * dpr, pulsePt[0], pulsePt[1], 6 * dpr);
        pg.addColorStop(0, 'rgba(255, 250, 232, 0.95)');
        pg.addColorStop(0.45, 'rgba(245, 205, 120, 0.55)');
        pg.addColorStop(1, 'rgba(245, 205, 120, 0)');
        ctx.fillStyle = pg;
        ctx.beginPath();
        ctx.arc(pulsePt[0], pulsePt[1], 6 * dpr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // 6. Silent glowing waypoint nodes
    for (const st of STOP_VECS) {
      const [rx, ry, rz] = rotatePoint(st.v, cosLon, sinLon, cosLat, sinLat);
      if (rz <= 0.03) continue;
      const px = cx + rx * R;
      const py = cy - ry * R;

      if (st.current) {
        const ring = (Math.sin(elapsed * 3.0) * 0.5 + 0.5) * 5 * dpr;
        ctx.beginPath();
        ctx.arc(px, py, 5.5 * dpr + ring, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 224, 152, 0.45)';
        ctx.lineWidth = 1.15 * dpr;
        ctx.stroke();
      }

      const haloR = 5.2 * st.weight * dpr;
      const hg = ctx.createRadialGradient(px, py, 0.5 * dpr, px, py, haloR);
      hg.addColorStop(0, 'rgba(255, 246, 218, 0.95)');
      hg.addColorStop(0.5, 'rgba(244, 201, 118, 0.42)');
      hg.addColorStop(1, 'rgba(244, 201, 118, 0)');
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(px, py, haloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(px, py, (st.current ? 2.8 : 2.0 * st.weight) * dpr, 0, Math.PI * 2);
      ctx.fillStyle = '#fff9e6';
      ctx.fill();
    }
  }

  return { draw };
}
