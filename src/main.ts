import * as THREE from 'three';
import { buildCity, updateTrafficLights } from './world/city';
import { Rider, Input } from './player/rider';
import { Traffic } from './traffic/traffic';
import { Hud } from './ui/hud';

/**
 * Taipei Rider — prototype entry point.
 * Wires together the procedural city, player bike, ambient traffic,
 * chase camera and HUD.
 */

const app = document.getElementById('app')!;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.domElement.classList.add('webgl');
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fc3e0);
scene.fog = new THREE.Fog(0xa8bfd4, 200, 950);

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 2400);

// Late-afternoon sun + sky fill.
const hemi = new THREE.HemisphereLight(0xcfe5ff, 0x5a6055, 0.95);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffe3b3, 2.4);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -95;
sun.shadow.camera.right = 95;
sun.shadow.camera.top = 95;
sun.shadow.camera.bottom = -95;
sun.shadow.camera.near = 10;
sun.shadow.camera.far = 420;
sun.shadow.bias = -0.0006;
scene.add(sun);
scene.add(sun.target);
const SUN_OFFSET = new THREE.Vector3(-140, 190, 90);

// World + actors.
const city = buildCity(scene);
const rider = new Rider();
scene.add(rider.group);
const traffic = new Traffic();
scene.add(traffic.group);
const input = new Input();
const hud = new Hud(city);

// Chase camera state.
const camPos = new THREE.Vector3(0, 6, 232);
const camTarget = new THREE.Vector3();
const tmpFwd = new THREE.Vector3();
const tmpDesired = new THREE.Vector3();

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();
let elapsed = 0;

function animate(): void {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 1 / 20);
  elapsed += dt;

  if (input.resetRequested) {
    input.resetRequested = false;
    rider.reset();
    // Snap the camera behind the bike after a reset.
    rider.forward(tmpFwd);
    camPos.copy(rider.position).addScaledVector(tmpFwd, -10).add(new THREE.Vector3(0, 4.5, 0));
  }

  rider.update(dt, input, city.colliders);
  traffic.update(dt, elapsed, rider.position);
  updateTrafficLights(elapsed);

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
  // Never let the camera sink below street level.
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

  hud.update(rider.speedKmh, rider.position, rider.heading);
  renderer.render(scene, camera);
}

animate();
