import * as THREE from 'three';
import { LANDMARKS, SPAWN } from './config';
import { TileManager } from './world/tiles';
import { Landmarks } from './world/landmarks';
import { Rider, Input } from './player/rider';
import { Traffic } from './traffic/traffic';
import { Hud } from './ui/hud';

/**
 * Taipei Rider — open-world motorcycle riding across the whole of
 * Taipei City at real scale. The map is baked from OpenStreetMap data
 * into 1 km tiles (© OpenStreetMap contributors, ODbL) and streamed
 * around the player; see scripts/fetch-osm.mjs + scripts/build-tiles.mjs.
 */

const app = document.getElementById('app')!;
const loadingEl = document.getElementById('loading')!;
const loadingText = document.getElementById('loading-text')!;
const loadingBar = document.getElementById('loading-bar-fill')!;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.domElement.classList.add('webgl');
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fc3e0);
scene.fog = new THREE.Fog(0xa8bfd4, 350, 2800);

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 9000);

// Late-afternoon sun + sky fill.
const hemi = new THREE.HemisphereLight(0xcfe5ff, 0x5a6055, 0.95);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffe3b3, 2.4);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -110;
sun.shadow.camera.right = 110;
sun.shadow.camera.top = 110;
sun.shadow.camera.bottom = -110;
sun.shadow.camera.near = 10;
sun.shadow.camera.far = 520;
sun.shadow.bias = -0.0006;
scene.add(sun);
scene.add(sun.target);
const SUN_OFFSET = new THREE.Vector3(-160, 220, 100);

const tiles = new TileManager(scene);
const landmarks = new Landmarks(scene);
const rider = new Rider();
scene.add(rider.group);
const traffic = new Traffic(tiles);
scene.add(traffic.group);
const input = new Input();
const hud = new Hud(tiles);

// Chase camera state, starting behind the bike at spawn.
rider.forward();
const camPos = new THREE.Vector3(SPAWN.x - 10, 5, SPAWN.z);
const camTarget = new THREE.Vector3();
const tmpFwd = new THREE.Vector3();
const tmpDesired = new THREE.Vector3();

// Quick-travel chips (also keys 1-7).
const chipsEl = document.getElementById('landmarks')!;
LANDMARKS.forEach((lm, i) => {
  const b = document.createElement('button');
  b.className = 'chip';
  b.textContent = `${i + 1} ${lm.name}`;
  b.addEventListener('click', () => { input.landmarkRequested = i; });
  chipsEl.appendChild(b);
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();
let started = false;

function animate(): void {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 1 / 20);
  if (!started) {
    renderer.render(scene, camera);
    return;
  }

  if (input.resetRequested) {
    input.resetRequested = false;
    rider.reset();
    rider.forward(tmpFwd);
    camPos.copy(rider.position).addScaledVector(tmpFwd, -10).add(new THREE.Vector3(0, 4.5, 0));
  }

  if (input.landmarkRequested >= 0) {
    const lm = LANDMARKS[input.landmarkRequested];
    input.landmarkRequested = -1;
    if (lm) {
      rider.teleport(lm.x, lm.z, lm.heading);
      rider.forward(tmpFwd);
      camPos.copy(rider.position).addScaledVector(tmpFwd, -10).add(new THREE.Vector3(0, 4.5, 0));
    }
  }

  tiles.update(rider.position);
  landmarks.update(dt, rider.position);
  rider.update(dt, input, (pos, r) => {
    const hitTile = tiles.collide(pos, r);
    const hitLandmark = landmarks.collide(pos, r);
    return hitTile || hitLandmark;
  });
  traffic.update(dt, rider.position);

  // --- Chase camera: smoothed follow, pulls back & widens FOV with speed.
  rider.forward(tmpFwd);
  const speedRatio = Math.min(1, Math.abs(rider.speed) / 38);
  const backDist = 8.5 + speedRatio * 3.5;
  const height = 3.6 + speedRatio * 0.9;
  tmpDesired
    .copy(rider.position)
    .addScaledVector(tmpFwd, -backDist)
    .add(new THREE.Vector3(0, height, 0));
  const posLerp = 1 - Math.exp(-dt * (rider.speed === 0 ? 3.5 : 5.5));
  camPos.lerp(tmpDesired, posLerp);
  camPos.y = Math.max(camPos.y, 1.6);
  camera.position.copy(camPos);
  camTarget.copy(rider.position).addScaledVector(tmpFwd, 9).add(new THREE.Vector3(0, 1.6, 0));
  camera.lookAt(camTarget);

  const targetFov = 62 + speedRatio * 13;
  if (Math.abs(camera.fov - targetFov) > 0.05) {
    camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 4);
    camera.updateProjectionMatrix();
  }

  // Keep the shadow camera centered on the player.
  sun.position.copy(rider.position).add(SUN_OFFSET);
  sun.target.position.copy(rider.position);

  hud.update(dt, rider.speedKmh, rider.position, rider.heading);
  renderer.render(scene, camera);
}

animate();

tiles
  .init(SPAWN.x, SPAWN.z, (done, total) => {
    loadingText.textContent = `載入台北地圖中… ${done}/${total}`;
    loadingBar.style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
  })
  .then(() => {
    loadingEl.classList.add('done');
    started = true;
    clock.getDelta();
  })
  .catch((err) => {
    loadingText.textContent = `地圖載入失敗：${err.message}（請確認 public/data 已產生）`;
  });
