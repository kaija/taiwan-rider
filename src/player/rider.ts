import * as THREE from 'three';
import { WORLD_HALF } from '../config';
import type { Collider } from '../world/city';

/** Keyboard + touch input state. */
export class Input {
  throttle = false;
  brake = false;
  left = false;
  right = false;
  handbrake = false;
  boost = false;
  /** Set true on R keydown; consumed by the game loop. */
  resetRequested = false;

  constructor() {
    const set = (code: string, down: boolean) => {
      switch (code) {
        case 'KeyW':
        case 'ArrowUp':
          this.throttle = down;
          break;
        case 'KeyS':
        case 'ArrowDown':
          this.brake = down;
          break;
        case 'KeyA':
        case 'ArrowLeft':
          this.left = down;
          break;
        case 'KeyD':
        case 'ArrowRight':
          this.right = down;
          break;
        case 'Space':
          this.handbrake = down;
          break;
        case 'ShiftLeft':
        case 'ShiftRight':
          this.boost = down;
          break;
        case 'KeyR':
          if (down) this.resetRequested = true;
          break;
      }
    };
    window.addEventListener('keydown', (e) => {
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      set(e.code, true);
    });
    window.addEventListener('keyup', (e) => set(e.code, false));
    window.addEventListener('blur', () => {
      this.throttle = this.brake = this.left = this.right = this.handbrake = this.boost = false;
    });

    // On-screen touch buttons (markup lives in index.html).
    if ('ontouchstart' in window) {
      document.getElementById('touch')?.classList.add('on');
      const bind = (id: string, prop: 'throttle' | 'brake' | 'left' | 'right') => {
        const el = document.getElementById(id);
        if (!el) return;
        const on = (e: Event) => {
          e.preventDefault();
          this[prop] = true;
        };
        const off = (e: Event) => {
          e.preventDefault();
          this[prop] = false;
        };
        el.addEventListener('pointerdown', on);
        el.addEventListener('pointerup', off);
        el.addEventListener('pointerleave', off);
        el.addEventListener('pointercancel', off);
      };
      bind('btn-gas', 'throttle');
      bind('btn-brake', 'brake');
      bind('btn-left', 'left');
      bind('btn-right', 'right');
    }
  }

  get steer(): number {
    return (this.left ? 1 : 0) - (this.right ? 1 : 0);
  }
}

const SPAWN = { x: 4.4, z: 215, heading: Math.PI }; // on a northbound lane
const MAX_SPEED = 38; // m/s ≈ 137 km/h
const BOOST_SPEED = 49;
const MAX_REVERSE = -6;

/**
 * Player motorcycle + rider, built from primitives, with simple arcade
 * riding physics: speed-sensitive steering, visual lean, AABB collision.
 */
export class Rider {
  readonly group = new THREE.Group();
  private leanGroup = new THREE.Group();
  private frontWheel: THREE.Mesh;
  private rearWheel: THREE.Mesh;
  private fork: THREE.Group;

  heading = SPAWN.heading;
  speed = 0; // m/s, signed
  private steerSmooth = 0;
  private lean = 0;

  constructor() {
    const { group, leanGroup, frontWheel, rearWheel, fork } = buildBikeModel();
    this.leanGroup = leanGroup;
    this.frontWheel = frontWheel;
    this.rearWheel = rearWheel;
    this.fork = fork;
    this.group.add(group);
    this.reset();
  }

  get position(): THREE.Vector3 {
    return this.group.position;
  }

  get speedKmh(): number {
    return Math.abs(this.speed) * 3.6;
  }

  /** Forward unit vector on XZ. */
  forward(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(Math.sin(this.heading), 0, Math.cos(this.heading));
  }

  reset(): void {
    this.group.position.set(SPAWN.x, 0, SPAWN.z);
    this.heading = SPAWN.heading;
    this.speed = 0;
    this.steerSmooth = 0;
    this.lean = 0;
  }

  update(dt: number, input: Input, colliders: Collider[]): void {
    // --- longitudinal physics -------------------------------------------
    const topSpeed = input.boost && input.throttle ? BOOST_SPEED : MAX_SPEED;
    if (input.throttle) {
      const accel = input.boost ? 23 : 15;
      // Ease off near top speed.
      this.speed += accel * dt * Math.max(0, 1 - this.speed / (topSpeed * 1.15));
    }
    if (input.brake) {
      if (this.speed > 0.5) this.speed -= 27 * dt;
      else this.speed = Math.max(MAX_REVERSE, this.speed - 7 * dt); // reverse
    }
    if (input.handbrake) {
      this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), 20 * dt);
    }
    // Drag + rolling resistance.
    this.speed -= this.speed * 0.22 * dt;
    if (!input.throttle && !input.brake) {
      this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), 2.2 * dt);
    }
    this.speed = THREE.MathUtils.clamp(this.speed, MAX_REVERSE, BOOST_SPEED);

    // --- steering ---------------------------------------------------------
    const steerTarget = input.steer;
    this.steerSmooth += (steerTarget - this.steerSmooth) * Math.min(1, dt * 9);
    const speedRatio = Math.min(1, Math.abs(this.speed) / MAX_SPEED);
    // Tight turns at low speed, stable at high speed; handbrake sharpens.
    let turnRate = THREE.MathUtils.lerp(1.85, 0.5, speedRatio);
    if (input.handbrake && Math.abs(this.speed) > 4) turnRate *= 1.7;
    const moving = THREE.MathUtils.clamp(Math.abs(this.speed) / 3, 0, 1);
    this.heading += this.steerSmooth * turnRate * moving * Math.sign(this.speed || 1) * dt;

    // --- integrate + collide ---------------------------------------------
    const fwd = this.forward();
    const pos = this.group.position;
    pos.addScaledVector(fwd, this.speed * dt);
    this.collide(colliders);
    pos.x = THREE.MathUtils.clamp(pos.x, -WORLD_HALF, WORLD_HALF);
    pos.z = THREE.MathUtils.clamp(pos.z, -WORLD_HALF, WORLD_HALF);

    // --- visuals ----------------------------------------------------------
    this.group.rotation.y = this.heading;
    const leanTarget = -this.steerSmooth * THREE.MathUtils.clamp(Math.abs(this.speed) / 22, 0, 1) * 0.6;
    this.lean += (leanTarget - this.lean) * Math.min(1, dt * 6);
    this.leanGroup.rotation.z = this.lean;
    // Slight pitch under acceleration / braking.
    this.leanGroup.rotation.x = THREE.MathUtils.clamp(
      (input.throttle ? -0.03 : 0) + (input.brake && this.speed > 1 ? 0.05 : 0),
      -0.05,
      0.06,
    );
    const wheelSpin = (this.speed * dt) / 0.35;
    this.frontWheel.rotation.x += wheelSpin;
    this.rearWheel.rotation.x += wheelSpin;
    this.fork.rotation.y = this.steerSmooth * 0.38;
  }

  /** Circle-vs-AABB push-out against buildings. */
  private collide(colliders: Collider[]): void {
    const pos = this.group.position;
    const r = 0.95;
    for (const c of colliders) {
      if (pos.x < c.minX - r || pos.x > c.maxX + r || pos.z < c.minZ - r || pos.z > c.maxZ + r) continue;
      const pushLeft = pos.x - (c.minX - r);
      const pushRight = c.maxX + r - pos.x;
      const pushBack = pos.z - (c.minZ - r);
      const pushFwd = c.maxZ + r - pos.z;
      const min = Math.min(pushLeft, pushRight, pushBack, pushFwd);
      if (min === pushLeft) pos.x = c.minX - r;
      else if (min === pushRight) pos.x = c.maxX + r;
      else if (min === pushBack) pos.z = c.minZ - r;
      else pos.z = c.maxZ + r;
      // Scrub speed on impact; a head-on hit nearly stops the bike.
      this.speed *= min < 0.4 ? 0.25 : 0.6;
    }
  }
}

/** Low-poly motorcycle + rider from primitives. Model faces +Z. */
function buildBikeModel(): {
  group: THREE.Group;
  leanGroup: THREE.Group;
  frontWheel: THREE.Mesh;
  rearWheel: THREE.Mesh;
  fork: THREE.Group;
} {
  const leanGroup = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: 0xc62f3b, roughness: 0.35, metalness: 0.3 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1d2126, roughness: 0.8 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xb9c2c9, roughness: 0.3, metalness: 0.8 });
  const tire = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.95 });

  const wheel = (radius: number, width: number) => {
    const g = new THREE.Group();
    const t = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, 20), tire);
    t.rotation.z = Math.PI / 2;
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.45, radius * 0.45, width + 0.02, 12), chrome);
    hub.rotation.z = Math.PI / 2;
    g.add(t, hub);
    // Wrap so rotation.x spins the wheel.
    const wrap = new THREE.Group();
    wrap.add(g);
    return wrap as unknown as THREE.Mesh;
  };

  const rearWheel = wheel(0.36, 0.16);
  rearWheel.position.set(0, 0.36, -0.74);
  leanGroup.add(rearWheel);

  // Front fork + wheel + handlebar steer together.
  const fork = new THREE.Group();
  fork.position.set(0, 0.78, 0.62);
  const frontWheel = wheel(0.34, 0.13);
  frontWheel.position.set(0, -0.44, 0.14);
  fork.add(frontWheel);
  for (const sx of [-0.09, 0.09]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.95, 8), chrome);
    leg.position.set(sx, -0.05, 0.05);
    leg.rotation.x = 0.32;
    fork.add(leg);
  }
  const bars = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.62, 8), dark);
  bars.rotation.z = Math.PI / 2;
  bars.position.set(0, 0.34, -0.08);
  fork.add(bars);
  const headlight = new THREE.Mesh(
    new THREE.BoxGeometry(0.24, 0.16, 0.1),
    new THREE.MeshStandardMaterial({ color: 0xfff2c4, emissive: 0xffe9a3, emissiveIntensity: 0.9 }),
  );
  headlight.position.set(0, 0.18, 0.16);
  fork.add(headlight);
  leanGroup.add(fork);

  // Bodywork.
  const tank = new THREE.Mesh(new THREE.SphereGeometry(0.34, 14, 10), paint);
  tank.scale.set(0.72, 0.62, 1.5);
  tank.position.set(0, 0.82, 0.12);
  tank.castShadow = true;
  leanGroup.add(tank);

  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.13, 0.78), dark);
  seat.position.set(0, 0.86, -0.42);
  seat.rotation.x = -0.06;
  leanGroup.add(seat);

  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.4), paint);
  tail.position.set(0, 0.8, -0.78);
  tail.rotation.x = 0.18;
  leanGroup.add(tail);

  const engine = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.42, 0.85), dark);
  engine.position.set(0, 0.45, -0.05);
  engine.castShadow = true;
  leanGroup.add(engine);

  const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.085, 0.85, 10), chrome);
  exhaust.rotation.x = Math.PI / 2 - 0.12;
  exhaust.position.set(0.24, 0.42, -0.45);
  leanGroup.add(exhaust);

  const taillight = new THREE.Mesh(
    new THREE.BoxGeometry(0.18, 0.08, 0.05),
    new THREE.MeshStandardMaterial({ color: 0xff2a2a, emissive: 0xcc1111, emissiveIntensity: 0.8 }),
  );
  taillight.position.set(0, 0.86, -0.98);
  leanGroup.add(taillight);

  // --- Rider --------------------------------------------------------------
  const jacket = new THREE.MeshStandardMaterial({ color: 0x14707e, roughness: 0.85 });
  const pants = new THREE.MeshStandardMaterial({ color: 0x2c3440, roughness: 0.9 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xe0ac84, roughness: 0.8 });

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.66, 0.28), jacket);
  torso.position.set(0, 1.32, -0.34);
  torso.rotation.x = 0.42; // hunched over the tank
  torso.castShadow = true;
  leanGroup.add(torso);

  const helmet = new THREE.Mesh(
    new THREE.SphereGeometry(0.21, 18, 14),
    new THREE.MeshStandardMaterial({ color: 0xf2f4f6, roughness: 0.25, metalness: 0.1 }),
  );
  helmet.position.set(0, 1.78, -0.08);
  helmet.castShadow = true;
  leanGroup.add(helmet);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.11, 0.06), dark);
  visor.position.set(0, 1.8, 0.12);
  visor.rotation.x = 0.25;
  leanGroup.add(visor);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.05, 0.4), paint);
  stripe.position.set(0, 1.97, -0.08);
  leanGroup.add(stripe);

  // Arms reaching to the bars, legs bent on the pegs.
  const limb = (from: THREE.Vector3, to: THREE.Vector3, r: number, mat: THREE.Material) => {
    const dir = to.clone().sub(from);
    const len = dir.length();
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.85, len, 8), mat);
    mesh.position.copy(from).addScaledVector(dir, 0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    leanGroup.add(mesh);
    return mesh;
  };
  for (const s of [-1, 1]) {
    limb(new THREE.Vector3(s * 0.26, 1.52, -0.22), new THREE.Vector3(s * 0.3, 1.14, 0.5), 0.075, jacket); // arm
    const glove = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), skin);
    glove.position.set(s * 0.3, 1.13, 0.52);
    leanGroup.add(glove);
    limb(new THREE.Vector3(s * 0.17, 1.02, -0.48), new THREE.Vector3(s * 0.3, 0.72, -0.02), 0.1, pants); // thigh
    limb(new THREE.Vector3(s * 0.3, 0.72, -0.02), new THREE.Vector3(s * 0.26, 0.38, -0.18), 0.08, pants); // shin
  }

  const group = new THREE.Group();
  group.add(leanGroup);
  return { group, leanGroup, frontWheel, rearWheel, fork };
}
