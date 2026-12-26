import * as THREE from 'three';
import { PITCH, ROAD_W, BLOCK, GRID, WORLD_HALF, roadLines, mulberry32 } from '../config';

/** Axis-aligned box collider on the XZ plane. */
export interface Collider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface CityData {
  colliders: Collider[];
  /** Block rectangles for the minimap. */
  blocks: { x: number; z: number; w: number; d: number }[];
  landmark: { x: number; z: number };
}

export type LightState = 'green' | 'yellow' | 'red';

/**
 * Traffic-light cycle (16 s): NS green, NS yellow, all red,
 * EW green, EW yellow, all red.
 */
export function lightState(axis: 'NS' | 'EW', time: number): LightState {
  const t = time % 16;
  if (axis === 'NS') {
    if (t < 6) return 'green';
    if (t < 7.5) return 'yellow';
    return 'red';
  }
  if (t >= 8 && t < 14) return 'green';
  if (t >= 14 && t < 15.5) return 'yellow';
  return 'red';
}

// ---------------------------------------------------------------- textures

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  draw(g);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Road surface: asphalt, double yellow center line, dashed lane lines. */
function roadTexture(): THREE.CanvasTexture {
  const tex = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#33373d';
    g.fillRect(0, 0, 256, 256);
    // asphalt speckle
    for (let i = 0; i < 900; i++) {
      g.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.12)';
      g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
    }
    // edge lines
    g.fillStyle = '#e8e8e2';
    g.fillRect(6, 0, 4, 256);
    g.fillRect(246, 0, 4, 256);
    // lane dividers (dashed white)
    g.fillRect(62, 10, 4, 90);
    g.fillRect(190, 10, 4, 90);
    // center double yellow
    g.fillStyle = '#e8b93c';
    g.fillRect(122, 0, 4, 256);
    g.fillRect(130, 0, 4, 256);
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** Zebra crossing stripes. */
function crosswalkTexture(): THREE.CanvasTexture {
  const tex = canvasTexture(256, 64, (g) => {
    g.clearRect(0, 0, 256, 64);
    g.fillStyle = 'rgba(240,240,235,0.92)';
    for (let x = 6; x < 250; x += 32) g.fillRect(x, 4, 18, 56);
  });
  return tex;
}

/** Building facade: grid of windows, some lit warm. */
function facadeTexture(rand: () => number, base: string): THREE.CanvasTexture {
  const tex = canvasTexture(128, 256, (g) => {
    g.fillStyle = base;
    g.fillRect(0, 0, 128, 256);
    const cols = 5;
    const rows = 12;
    const cw = 128 / cols;
    const ch = 256 / rows;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const lit = rand() < 0.28;
        g.fillStyle = lit ? '#ffd98a' : rand() < 0.5 ? '#2c3844' : '#42566b';
        g.fillRect(x * cw + 4, y * ch + 4, cw - 8, ch - 9);
        // balcony / AC unit hint
        if (rand() < 0.35) {
          g.fillStyle = 'rgba(0,0,0,0.18)';
          g.fillRect(x * cw + 3, y * ch + ch - 5, cw - 6, 3);
        }
      }
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** Abstract shop sign: bright board with glyph-like bars (no real brands). */
function signTexture(rand: () => number, bg: string): THREE.CanvasTexture {
  return canvasTexture(256, 64, (g) => {
    g.fillStyle = bg;
    g.fillRect(0, 0, 256, 64);
    g.fillStyle = '#ffffff';
    const chars = 3 + Math.floor(rand() * 3);
    const cw = 256 / (chars + 1);
    for (let i = 0; i < chars; i++) {
      const x = cw * (i + 0.5) - 14;
      // pseudo-character: a few strokes
      g.fillRect(x, 14, 28, 5);
      g.fillRect(x + 11, 14, 5, 36);
      g.fillRect(x + 2, 30, 24, 5);
      if (rand() < 0.7) g.fillRect(x + 4, 44, 20, 5);
      if (rand() < 0.5) g.fillRect(x, 20, 5, 26);
    }
  });
}

/** Traffic light head face for a given state. */
function lightFaceTexture(state: LightState): THREE.CanvasTexture {
  return canvasTexture(64, 160, (g) => {
    g.fillStyle = '#15181c';
    g.fillRect(0, 0, 64, 160);
    const lamps: [LightState, string, number][] = [
      ['red', '#ff3b30', 28],
      ['yellow', '#ffcc02', 80],
      ['green', '#2ee66b', 132],
    ];
    for (const [name, color, cy] of lamps) {
      g.beginPath();
      g.arc(32, cy, 19, 0, Math.PI * 2);
      g.fillStyle = state === name ? color : '#2a2f36';
      g.fill();
      if (state === name) {
        g.beginPath();
        g.arc(32, cy, 26, 0, Math.PI * 2);
        g.fillStyle = color + '33';
        g.fill();
      }
    }
  });
}

// ------------------------------------------------------------------- build

const BUILDING_COLORS = ['#b8b0a4', '#9fb4c0', '#c9b8a3', '#a8b8a0', '#c4a69a', '#8fa3b8', '#d6cfc4', '#b5c4ce', '#cbb9a0'];
const SHOP_COLORS = ['#d64541', '#1abc9c', '#f39c12', '#2e86de', '#e84393', '#00b8a9', '#f368e0', '#ff7f50', '#10ac84', '#ee5253'];

// Shared materials for traffic-light heads, swapped per phase.
let matNS: THREE.MeshBasicMaterial;
let matEW: THREE.MeshBasicMaterial;
let faceTex: Record<LightState, THREE.CanvasTexture>;

export function updateTrafficLights(time: number): void {
  if (!matNS) return;
  matNS.map = faceTex[lightState('NS', time)];
  matEW.map = faceTex[lightState('EW', time)];
  matNS.needsUpdate = true;
  matEW.needsUpdate = true;
}

export function buildCity(scene: THREE.Scene): CityData {
  const rand = mulberry32(20261227);
  const colliders: Collider[] = [];
  const blocks: CityData['blocks'] = [];
  const lines = roadLines();
  const span = WORLD_HALF * 2;

  // Ground base (extends far so fog can blend it into the horizon).
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(2400, 2400),
    new THREE.MeshStandardMaterial({ color: 0x565d52, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.05;
  ground.receiveShadow = true;
  scene.add(ground);

  // ---- Roads -------------------------------------------------------------
  const roadTex = roadTexture();
  const roadMat = new THREE.MeshStandardMaterial({ map: roadTex, roughness: 0.95 });
  const roadGeoNS = new THREE.PlaneGeometry(ROAD_W, span);
  const roadGeoEW = new THREE.PlaneGeometry(span, ROAD_W);
  // Repeat markings every 16 m along the road.
  const repeat = span / 16;

  for (const x of lines) {
    const tex = roadTex.clone();
    tex.needsUpdate = true;
    tex.repeat.set(1, repeat);
    const road = new THREE.Mesh(roadGeoNS, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
    road.rotation.x = -Math.PI / 2;
    road.position.set(x, 0.02, 0);
    road.receiveShadow = true;
    scene.add(road);
  }
  for (const z of lines) {
    const tex = roadTex.clone();
    tex.needsUpdate = true;
    tex.repeat.set(repeat, 1);
    tex.rotation = Math.PI / 2;
    tex.center.set(0.5, 0.5);
    const road = new THREE.Mesh(roadGeoEW, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
    road.rotation.x = -Math.PI / 2;
    road.position.set(0, 0.021, z);
    road.receiveShadow = true;
    scene.add(road);
  }
  void roadMat;

  // ---- Intersections, crosswalks, traffic lights -------------------------
  const asphaltMat = new THREE.MeshStandardMaterial({ color: 0x33373d, roughness: 0.95 });
  const crossTex = crosswalkTexture();
  const crossMat = new THREE.MeshBasicMaterial({ map: crossTex, transparent: true, depthWrite: false });
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x3c434a, roughness: 0.6, metalness: 0.4 });

  faceTex = {
    red: lightFaceTexture('red'),
    yellow: lightFaceTexture('yellow'),
    green: lightFaceTexture('green'),
  };
  matNS = new THREE.MeshBasicMaterial({ map: faceTex.green });
  matEW = new THREE.MeshBasicMaterial({ map: faceTex.red });
  const headSideMat = new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.7 });

  const interGeo = new THREE.PlaneGeometry(ROAD_W, ROAD_W);
  const crossGeo = new THREE.PlaneGeometry(ROAD_W - 3, 3.2);
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.09, 3.6, 6);
  const headGeo = new THREE.BoxGeometry(0.42, 1.05, 0.32);
  const half = ROAD_W / 2;

  for (const ix of lines) {
    for (const iz of lines) {
      const patch = new THREE.Mesh(interGeo, asphaltMat);
      patch.rotation.x = -Math.PI / 2;
      patch.position.set(ix, 0.03, iz);
      patch.receiveShadow = true;
      scene.add(patch);

      // Crosswalks on all four approaches.
      const approaches: [number, number, number][] = [
        [ix, iz - half - 1.8, 0],
        [ix, iz + half + 1.8, 0],
        [ix - half - 1.8, iz, Math.PI / 2],
        [ix + half + 1.8, iz, Math.PI / 2],
      ];
      for (const [cx, cz, rot] of approaches) {
        const cw = new THREE.Mesh(crossGeo, crossMat);
        cw.rotation.x = -Math.PI / 2;
        cw.rotation.z = rot;
        cw.position.set(cx, 0.04, cz);
        scene.add(cw);
      }

      // Traffic lights at the four corners, each facing one approach.
      // [cornerX, cornerZ, faceRotationY, axis served]
      const corners: [number, number, number, 'NS' | 'EW'][] = [
        [ix + half + 1.1, iz - half - 1.1, Math.PI, 'NS'], // faces southbound? faces +z traffic coming from north
        [ix - half - 1.1, iz + half + 1.1, 0, 'NS'],
        [ix - half - 1.1, iz - half - 1.1, Math.PI / 2, 'EW'],
        [ix + half + 1.1, iz + half + 1.1, -Math.PI / 2, 'EW'],
      ];
      for (const [px, pz, rotY, axis] of corners) {
        const pole = new THREE.Mesh(poleGeo, poleMat);
        pole.position.set(px, 1.8, pz);
        scene.add(pole);
        const face = axis === 'NS' ? matNS : matEW;
        const head = new THREE.Mesh(headGeo, [headSideMat, headSideMat, headSideMat, headSideMat, face, headSideMat]);
        head.position.set(px, 3.55, pz);
        head.rotation.y = rotY;
        scene.add(head);
      }
    }
  }

  // ---- Blocks: sidewalks, buildings, storefronts -------------------------
  const sidewalkMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a3, roughness: 1 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x6b6f72, roughness: 1 });
  const facades = BUILDING_COLORS.map((c) => facadeTexture(rand, c));
  const signs = SHOP_COLORS.map((c) => signTexture(rand, c));

  // Landmark replaces this block (north-east quadrant).
  const landmarkBlock = { i: 1, j: -2 };
  const landmark = {
    x: (landmarkBlock.i + 0.5) * PITCH,
    z: (landmarkBlock.j + 0.5) * PITCH,
  };

  for (let i = -GRID; i < GRID; i++) {
    for (let j = -GRID; j < GRID; j++) {
      const cx = (i + 0.5) * PITCH;
      const cz = (j + 0.5) * PITCH;
      blocks.push({ x: cx, z: cz, w: BLOCK, d: BLOCK });

      const slab = new THREE.Mesh(new THREE.BoxGeometry(BLOCK, 0.18, BLOCK), sidewalkMat);
      slab.position.set(cx, 0.09, cz);
      slab.receiveShadow = true;
      scene.add(slab);

      if (i === landmarkBlock.i && j === landmarkBlock.j) {
        buildLandmark(scene, landmark.x, landmark.z, colliders);
        continue;
      }

      // Subdivide the block into lots.
      const lots: { x: number; z: number; w: number; d: number }[] = [];
      const style = rand();
      if (style < 0.18) {
        lots.push({ x: cx, z: cz, w: BLOCK - 14, d: BLOCK - 14 }); // single tower
      } else if (style < 0.55) {
        // 2x2
        const s = (BLOCK - 10) / 2;
        for (const dx of [-1, 1])
          for (const dz of [-1, 1])
            lots.push({ x: cx + (dx * (s + 2)) / 2, z: cz + (dz * (s + 2)) / 2, w: s - rand() * 4, d: s - rand() * 4 });
      } else {
        // rows of shophouses
        const rows = 2;
        const per = 3;
        const w = (BLOCK - 10) / per;
        const d = (BLOCK - 10) / rows;
        for (let r = 0; r < rows; r++)
          for (let c = 0; c < per; c++)
            lots.push({
              x: cx - (BLOCK - 10) / 2 + w * (c + 0.5),
              z: cz - (BLOCK - 10) / 2 + d * (r + 0.5),
              w: w - 1.5,
              d: d - 2,
            });
      }

      const distCenter = Math.hypot(cx, cz);
      for (const lot of lots) {
        const tallBias = Math.max(0, 1 - distCenter / (GRID * PITCH));
        const h = 11 + rand() * 22 + tallBias * rand() * 42;
        const tex = facades[Math.floor(rand() * facades.length)].clone();
        tex.needsUpdate = true;
        tex.repeat.set(Math.max(1, Math.round(lot.w / 11)), Math.max(1, Math.round(h / 26)));
        const wallMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 });
        const building = new THREE.Mesh(new THREE.BoxGeometry(lot.w, h, lot.d), [
          wallMat, wallMat, roofMat, roofMat, wallMat, wallMat,
        ]);
        building.position.set(lot.x, h / 2 + 0.18, lot.z);
        building.castShadow = true;
        building.receiveShadow = true;
        scene.add(building);
        colliders.push({
          minX: lot.x - lot.w / 2,
          maxX: lot.x + lot.w / 2,
          minZ: lot.z - lot.d / 2,
          maxZ: lot.z + lot.d / 2,
        });

        // Rooftop clutter: water tank / AC boxes, very Taipei.
        if (rand() < 0.7) {
          const tank = new THREE.Mesh(
            new THREE.CylinderGeometry(1.1, 1.1, 1.6, 10),
            new THREE.MeshStandardMaterial({ color: 0xb9c2c9, roughness: 0.7 }),
          );
          tank.position.set(lot.x + (rand() - 0.5) * lot.w * 0.5, h + 1, lot.z + (rand() - 0.5) * lot.d * 0.5);
          scene.add(tank);
        }

        // Ground-floor storefront + sign on the street-facing side.
        if (rand() < 0.85) {
          const shopColor = SHOP_COLORS[Math.floor(rand() * SHOP_COLORS.length)];
          const shop = new THREE.Mesh(
            new THREE.BoxGeometry(lot.w + 0.4, 3.6, lot.d + 0.4),
            new THREE.MeshStandardMaterial({ color: new THREE.Color(shopColor).multiplyScalar(0.55), roughness: 0.85 }),
          );
          shop.position.set(lot.x, 1.98, lot.z);
          scene.add(shop);

          const signTex = signs[Math.floor(rand() * signs.length)];
          const signMat = new THREE.MeshBasicMaterial({ map: signTex });
          // Signs on all four sides so streets always feel alive.
          const signGeoH = new THREE.PlaneGeometry(Math.min(lot.w, 14), 1.5);
          const signGeoV = new THREE.PlaneGeometry(Math.min(lot.d, 14), 1.5);
          const mkSign = (geo: THREE.PlaneGeometry, x: number, z: number, rotY: number) => {
            const s = new THREE.Mesh(geo, signMat);
            s.position.set(x, 4.6, z);
            s.rotation.y = rotY;
            scene.add(s);
          };
          mkSign(signGeoH, lot.x, lot.z + lot.d / 2 + 0.25, 0);
          mkSign(signGeoH, lot.x, lot.z - lot.d / 2 - 0.25, Math.PI);
          mkSign(signGeoV, lot.x + lot.w / 2 + 0.25, lot.z, Math.PI / 2);
          mkSign(signGeoV, lot.x - lot.w / 2 - 0.25, lot.z, -Math.PI / 2);
        }
      }
    }
  }

  buildStreetFurniture(scene, rand);
  buildMountains(scene, rand);

  return { colliders, blocks, landmark };
}

/** Generic tiered skyscraper silhouette (landmark, no logos/branding). */
function buildLandmark(scene: THREE.Scene, x: number, z: number, colliders: Collider[]): void {
  const group = new THREE.Group();
  const glass = new THREE.MeshStandardMaterial({ color: 0x5f8f7b, roughness: 0.35, metalness: 0.55 });
  const trim = new THREE.MeshStandardMaterial({ color: 0xd8c98a, roughness: 0.5, metalness: 0.4 });

  // Podium mall base.
  const podium = new THREE.Mesh(new THREE.BoxGeometry(46, 14, 46), new THREE.MeshStandardMaterial({ color: 0xa9b4ac, roughness: 0.8 }));
  podium.position.y = 7;
  podium.castShadow = true;
  podium.receiveShadow = true;
  group.add(podium);

  // Eight tapering tiers, each flaring slightly at the top like a pagoda.
  let y = 14;
  let w = 26;
  for (let tier = 0; tier < 8; tier++) {
    const tierH = 17;
    const seg = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.62, w * 0.52, tierH, 4), glass);
    seg.rotation.y = Math.PI / 4;
    seg.position.y = y + tierH / 2;
    seg.castShadow = true;
    group.add(seg);
    const lip = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.66, w * 0.66, 1.1, 4), trim);
    lip.rotation.y = Math.PI / 4;
    lip.position.y = y + tierH;
    group.add(lip);
    y += tierH;
    w *= 0.9;
  }
  // Spire.
  const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 1.6, 34, 8), trim);
  spire.position.y = y + 17;
  group.add(spire);

  group.position.set(x, 0.18, z);
  scene.add(group);
  colliders.push({ minX: x - 23, maxX: x + 23, minZ: z - 23, maxZ: z + 23 });
}

/** Streetlights and street trees as instanced meshes. */
function buildStreetFurniture(scene: THREE.Scene, rand: () => number): void {
  const lines = roadLines();
  const lampPos: { x: number; z: number; rotY: number }[] = [];
  const treePos: { x: number; z: number; s: number }[] = [];

  for (const line of lines) {
    for (let d = -WORLD_HALF + 24; d < WORLD_HALF - 10; d += 40) {
      const nearIntersection = Math.abs(((d % PITCH) + PITCH) % PITCH) < ROAD_W / 2 + 6;
      if (nearIntersection) continue;
      const side = rand() < 0.5 ? 1 : -1;
      lampPos.push({ x: line + side * (ROAD_W / 2 + 1), z: d, rotY: side > 0 ? -Math.PI / 2 : Math.PI / 2 });
      lampPos.push({ x: d, z: line + side * (ROAD_W / 2 + 1), rotY: side > 0 ? Math.PI : 0 });
    }
    for (let d = -WORLD_HALF + 16; d < WORLD_HALF - 8; d += 18) {
      const m = ((d % PITCH) + PITCH) % PITCH;
      if (m < ROAD_W / 2 + 5 || m > PITCH - ROAD_W / 2 - 5) continue;
      if (rand() < 0.35) continue;
      const side = rand() < 0.5 ? 1 : -1;
      treePos.push({ x: line + side * (ROAD_W / 2 + 2.6), z: d + rand() * 4, s: 0.8 + rand() * 0.5 });
    }
  }

  const dummy = new THREE.Object3D();

  // Lamp poles + arms + heads.
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 7, 6);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x454c54, roughness: 0.6, metalness: 0.4 });
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, lampPos.length);
  const headGeo = new THREE.BoxGeometry(0.35, 0.18, 1.7);
  const headMat = new THREE.MeshStandardMaterial({ color: 0xf5eeda, emissive: 0x665c3a, roughness: 0.5 });
  const heads = new THREE.InstancedMesh(headGeo, headMat, lampPos.length);
  lampPos.forEach((p, i) => {
    dummy.position.set(p.x, 3.5, p.z);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    poles.setMatrixAt(i, dummy.matrix);
    // Head reaches out over the road.
    const fx = Math.sin(p.rotY);
    const fz = Math.cos(p.rotY);
    dummy.position.set(p.x + fx * 0.8, 7, p.z + fz * 0.8);
    dummy.rotation.set(0, p.rotY, 0);
    dummy.updateMatrix();
    heads.setMatrixAt(i, dummy.matrix);
  });
  scene.add(poles, heads);

  // Trees: trunk + canopy.
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.22, 2.6, 6);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5d4632, roughness: 1 });
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treePos.length);
  const canopyGeo = new THREE.IcosahedronGeometry(2.1, 1);
  const canopyMat = new THREE.MeshStandardMaterial({ color: 0x4e7d46, roughness: 1, flatShading: true });
  const canopies = new THREE.InstancedMesh(canopyGeo, canopyMat, treePos.length);
  canopies.castShadow = true;
  treePos.forEach((p, i) => {
    dummy.position.set(p.x, 1.3 * p.s, p.z);
    dummy.rotation.set(0, rand() * Math.PI, 0);
    dummy.scale.setScalar(p.s);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    dummy.position.y = (2.6 + 1.7) * p.s;
    dummy.updateMatrix();
    canopies.setMatrixAt(i, dummy.matrix);
  });
  dummy.scale.setScalar(1);
  scene.add(trunks, canopies);
}

/** Hazy mountain ring on the horizon (Yangmingshan vibes). */
function buildMountains(scene: THREE.Scene, rand: () => number): void {
  const mat = new THREE.MeshStandardMaterial({ color: 0x6d8a7d, roughness: 1, flatShading: true });
  for (let i = 0; i < 26; i++) {
    const angle = (i / 26) * Math.PI * 2 + rand() * 0.15;
    const radius = 780 + rand() * 260;
    const h = 130 + rand() * 190;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(240 + rand() * 200, h, 7), mat);
    cone.position.set(Math.cos(angle) * radius, h / 2 - 12, Math.sin(angle) * radius);
    cone.rotation.y = rand() * Math.PI;
    scene.add(cone);
  }
}
