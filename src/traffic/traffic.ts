import * as THREE from 'three';
import { PITCH, ROAD_W, GRID, CAR_LANE, SCOOTER_LANE, mulberry32 } from '../config';
import { lightState } from '../world/city';

/**
 * Ambient traffic: cars, yellow taxis and a healthy swarm of scooters.
 * Vehicles follow right-hand-traffic lanes on the street grid, turn at
 * intersections, stop at red lights and keep spacing from each other.
 */

const DIRS = [
  { x: 1, z: 0 }, // east
  { x: 0, z: 1 }, // south
  { x: -1, z: 0 }, // west
  { x: 0, z: -1 }, // north
];

type Kind = 'car' | 'taxi' | 'scooter';

interface Vehicle {
  group: THREE.Group;
  kind: Kind;
  lane: number;
  length: number;
  cruise: number;
  speed: number;
  dirIdx: number;
  phase: 'approach' | 'exit';
  /** Grid indices of the intersection currently being approached/crossed. */
  ix: number;
  iz: number;
  target: THREE.Vector3;
  basePos: THREE.Vector3;
  heading: number;
  weavePhase: number;
}

const HALF = ROAD_W / 2;

function rightOf(dirIdx: number): { x: number; z: number } {
  const d = DIRS[dirIdx];
  return { x: -d.z, z: d.x };
}

/** Stop-line point before intersection (ix, iz) when travelling dirIdx. */
function approachPoint(ix: number, iz: number, dirIdx: number, lane: number): THREE.Vector3 {
  const d = DIRS[dirIdx];
  const r = rightOf(dirIdx);
  return new THREE.Vector3(
    ix * PITCH - d.x * (HALF + 4.8) + r.x * lane,
    0,
    iz * PITCH - d.z * (HALF + 4.8) + r.z * lane,
  );
}

/** Point just past the intersection after turning into dirIdx. */
function exitPoint(ix: number, iz: number, dirIdx: number, lane: number): THREE.Vector3 {
  const d = DIRS[dirIdx];
  const r = rightOf(dirIdx);
  return new THREE.Vector3(
    ix * PITCH + d.x * (HALF + 5) + r.x * lane,
    0,
    iz * PITCH + d.z * (HALF + 5) + r.z * lane,
  );
}

export class Traffic {
  readonly group = new THREE.Group();
  private vehicles: Vehicle[] = [];
  private rand = mulberry32(987654);

  constructor() {
    const spawn = (kind: Kind, count: number) => {
      for (let i = 0; i < count; i++) this.vehicles.push(this.makeVehicle(kind));
    };
    spawn('car', 15);
    spawn('taxi', 6);
    spawn('scooter', 26);
    for (const v of this.vehicles) this.group.add(v.group);
  }

  private makeVehicle(kind: Kind): Vehicle {
    const rand = this.rand;
    const lane = kind === 'scooter' ? SCOOTER_LANE : CAR_LANE;
    const dirIdx = Math.floor(rand() * 4);
    const d = DIRS[dirIdx];
    const r = rightOf(dirIdx);
    // Random road line and position along it.
    const lineIdx = Math.floor(rand() * (GRID * 2 + 1)) - GRID;
    const along = (rand() * 2 - 1) * GRID * PITCH * 0.92;
    const basePos = new THREE.Vector3();
    if (d.x !== 0) basePos.set(along, 0, lineIdx * PITCH + r.z * lane);
    else basePos.set(lineIdx * PITCH + r.x * lane, 0, along);

    // Next intersection ahead.
    let ix = lineIdx;
    let iz = lineIdx;
    if (d.x > 0) { iz = lineIdx; ix = Math.min(GRID, Math.floor(along / PITCH) + 1); }
    if (d.x < 0) { iz = lineIdx; ix = Math.max(-GRID, Math.ceil(along / PITCH) - 1); }
    if (d.z > 0) { ix = lineIdx; iz = Math.min(GRID, Math.floor(along / PITCH) + 1); }
    if (d.z < 0) { ix = lineIdx; iz = Math.max(-GRID, Math.ceil(along / PITCH) - 1); }

    const group = kind === 'scooter' ? buildScooter(rand) : buildCar(rand, kind === 'taxi');
    group.position.copy(basePos);
    const heading = Math.atan2(d.x, d.z);
    group.rotation.y = heading;

    return {
      group,
      kind,
      lane,
      length: kind === 'scooter' ? 1.9 : 4.3,
      cruise: kind === 'scooter' ? 8 + rand() * 3.5 : 9 + rand() * 3.5,
      speed: 6,
      dirIdx,
      phase: 'approach',
      ix,
      iz,
      target: approachPoint(ix, iz, dirIdx, lane),
      basePos,
      heading,
      weavePhase: rand() * Math.PI * 2,
    };
  }

  update(dt: number, time: number, playerPos: THREE.Vector3): void {
    for (const v of this.vehicles) {
      const desired = this.desiredSpeed(v, time, playerPos);
      const rate = desired > v.speed ? 5.5 : 15;
      v.speed += THREE.MathUtils.clamp(desired - v.speed, -rate * dt, rate * dt);
      v.speed = Math.max(0, v.speed);

      // Steer toward the current target point.
      const toTarget = v.target.clone().sub(v.basePos);
      toTarget.y = 0;
      const dist = toTarget.length();
      if (dist > 0.01) {
        const targetHeading = Math.atan2(toTarget.x, toTarget.z);
        let diff = targetHeading - v.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        v.heading += THREE.MathUtils.clamp(diff, -2.2 * dt, 2.2 * dt);
      }
      v.basePos.x += Math.sin(v.heading) * v.speed * dt;
      v.basePos.z += Math.cos(v.heading) * v.speed * dt;

      // Phase transitions.
      if (v.phase === 'approach' && dist < 2.0) {
        const axis = DIRS[v.dirIdx].x !== 0 ? 'EW' : 'NS';
        if (lightState(axis, time) !== 'red') this.beginCrossing(v);
      } else if (v.phase === 'exit' && dist < 2.2) {
        const d = DIRS[v.dirIdx];
        v.ix = THREE.MathUtils.clamp(v.ix + d.x, -GRID, GRID);
        v.iz = THREE.MathUtils.clamp(v.iz + d.z, -GRID, GRID);
        v.phase = 'approach';
        v.target = approachPoint(v.ix, v.iz, v.dirIdx, v.lane);
      }

      // Visual position (scooters weave a little within their lane).
      v.group.position.copy(v.basePos);
      if (v.kind === 'scooter' && v.speed > 1) {
        const r = rightOf(v.dirIdx);
        const weave = Math.sin(time * 1.6 + v.weavePhase) * 0.4;
        v.group.position.x += r.x * weave;
        v.group.position.z += r.z * weave;
      }
      v.group.rotation.y = v.heading;
    }
  }

  /** Choose a turn (or straight) and head for the exit point. */
  private beginCrossing(v: Vehicle): void {
    const rand = this.rand;
    const options: { dir: number; weight: number }[] = [
      { dir: v.dirIdx, weight: 0.55 },
      { dir: (v.dirIdx + 1) % 4, weight: 0.22 }, // right turn (dirs are CW in xz)
      { dir: (v.dirIdx + 3) % 4, weight: 0.23 }, // left turn
    ];
    // Never drive off the grid: drop options that exit the world.
    const legal = options.filter(({ dir }) => {
      const d = DIRS[dir];
      const nx = v.ix + d.x;
      const nz = v.iz + d.z;
      return nx >= -GRID && nx <= GRID && nz >= -GRID && nz <= GRID;
    });
    const pool = legal.length > 0 ? legal : options;
    let roll = rand() * pool.reduce((s, o) => s + o.weight, 0);
    let chosen = pool[0].dir;
    for (const o of pool) {
      roll -= o.weight;
      if (roll <= 0) {
        chosen = o.dir;
        break;
      }
    }
    v.dirIdx = chosen;
    v.phase = 'exit';
    v.target = exitPoint(v.ix, v.iz, chosen, v.lane);
  }

  private desiredSpeed(v: Vehicle, time: number, playerPos: THREE.Vector3): number {
    let desired = v.cruise;
    const d = DIRS[v.dirIdx];

    // Stop at red (and usually yellow) lights on approach.
    if (v.phase === 'approach') {
      const axis = d.x !== 0 ? 'EW' : 'NS';
      const state = lightState(axis, time);
      const dist = v.basePos.distanceTo(v.target);
      if (state === 'red' && dist < 34) {
        desired = Math.min(desired, v.cruise * THREE.MathUtils.clamp((dist - 1.2) / 14, 0, 1));
      } else if (state === 'yellow' && dist > 7 && dist < 30) {
        desired = Math.min(desired, v.cruise * THREE.MathUtils.clamp((dist - 1.2) / 14, 0, 1));
      }
    }

    // Keep spacing from the vehicle ahead in the same lane/direction.
    for (const other of this.vehicles) {
      if (other === v || other.dirIdx !== v.dirIdx) continue;
      const dx = other.basePos.x - v.basePos.x;
      const dz = other.basePos.z - v.basePos.z;
      const ahead = dx * d.x + dz * d.z;
      if (ahead <= 0 || ahead > 16) continue;
      const lateral = Math.abs(dx * -d.z + dz * d.x);
      if (lateral > 1.9) continue;
      const gap = ahead - (v.length + other.length) / 2;
      if (gap < 9) {
        desired = Math.min(desired, other.speed * THREE.MathUtils.clamp(gap / 7, 0, 1));
        if (gap < 1.6) desired = 0;
      }
    }

    // Brake for the player if they are right ahead.
    const pdx = playerPos.x - v.basePos.x;
    const pdz = playerPos.z - v.basePos.z;
    const pAhead = pdx * d.x + pdz * d.z;
    const pLateral = Math.abs(pdx * -d.z + pdz * d.x);
    if (pAhead > 0 && pAhead < 11 && pLateral < 1.8) {
      desired = Math.min(desired, v.cruise * THREE.MathUtils.clamp((pAhead - 3) / 8, 0, 1));
    }

    return desired;
  }
}

// ------------------------------------------------------------------- models

const CAR_COLORS = [0xf2f3f5, 0xc9ced4, 0x2b2f36, 0x35506e, 0x8c2f39, 0x51707e, 0xd8d3c8, 0x44546a];
const SCOOTER_COLORS = [0xd64541, 0x2e86de, 0xf5f6fa, 0x2f3640, 0xfbc531, 0x00b8a9, 0xe84393, 0x7f8fa6];

function buildCar(rand: () => number, taxi: boolean): THREE.Group {
  const g = new THREE.Group();
  const color = taxi ? 0xf7b731 : CAR_COLORS[Math.floor(rand() * CAR_COLORS.length)];
  const paint = new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.35 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x1c2733, roughness: 0.2, metalness: 0.5 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.9 });

  const body = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.58, 4.3), paint);
  body.position.y = 0.58;
  body.castShadow = true;
  g.add(body);
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.52, 2.15), glass);
  cabin.position.set(0, 1.1, -0.12);
  cabin.castShadow = true;
  g.add(cabin);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.07, 1.9), paint);
  roof.position.set(0, 1.39, -0.12);
  g.add(roof);

  const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 14);
  for (const [wx, wz] of [[-0.82, 1.42], [0.82, 1.42], [-0.82, -1.42], [0.82, -1.42]] as const) {
    const w = new THREE.Mesh(wheelGeo, dark);
    w.rotation.z = Math.PI / 2;
    w.position.set(wx, 0.34, wz);
    g.add(w);
  }

  const headMat = new THREE.MeshStandardMaterial({ color: 0xfff2c4, emissive: 0xffe9a3, emissiveIntensity: 0.7 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0xff2a2a, emissive: 0xaa1111, emissiveIntensity: 0.6 });
  for (const sx of [-0.62, 0.62]) {
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.14, 0.06), headMat);
    h.position.set(sx, 0.68, 2.16);
    g.add(h);
    const t = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.12, 0.06), tailMat);
    t.position.set(sx, 0.72, -2.16);
    g.add(t);
  }

  if (taxi) {
    const sign = new THREE.Mesh(
      new THREE.BoxGeometry(0.72, 0.22, 0.3),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xddddbb, emissiveIntensity: 0.5 }),
    );
    sign.position.set(0, 1.56, -0.12);
    g.add(sign);
  }
  return g;
}

function buildScooter(rand: () => number): THREE.Group {
  const g = new THREE.Group();
  const color = SCOOTER_COLORS[Math.floor(rand() * SCOOTER_COLORS.length)];
  const paint = new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.2 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1d2126, roughness: 0.9 });

  const floor = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 1.15), paint);
  floor.position.set(0, 0.42, 0.05);
  floor.castShadow = true;
  g.add(floor);
  const shield = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.85, 0.14), paint);
  shield.position.set(0, 0.85, 0.58);
  shield.rotation.x = -0.28;
  g.add(shield);
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.16, 0.85), dark);
  seat.position.set(0, 0.82, -0.32);
  g.add(seat);
  const rear = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.42, 0.55), paint);
  rear.position.set(0, 0.58, -0.72);
  g.add(rear);

  // Delivery top box on some scooters — a very Taipei sight.
  if (rand() < 0.4) {
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.52, 0.52, 0.52),
      new THREE.MeshStandardMaterial({ color: [0x2ecc71, 0xe74c3c, 0xf39c12][Math.floor(rand() * 3)], roughness: 0.7 }),
    );
    box.position.set(0, 1.12, -0.85);
    box.castShadow = true;
    g.add(box);
  }

  const wheelGeo = new THREE.CylinderGeometry(0.27, 0.27, 0.11, 14);
  for (const wz of [0.78, -0.82]) {
    const w = new THREE.Mesh(wheelGeo, dark);
    w.rotation.z = Math.PI / 2;
    w.position.set(0, 0.27, wz);
    g.add(w);
  }
  const head = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 0.14, 0.06),
    new THREE.MeshStandardMaterial({ color: 0xfff2c4, emissive: 0xffe9a3, emissiveIntensity: 0.8 }),
  );
  head.position.set(0, 1.12, 0.72);
  g.add(head);

  // Rider blob.
  const jacketColors = [0x34495e, 0x7f8c8d, 0xc0392b, 0x2471a3, 0x229954, 0x5d4037];
  const torso = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.62, 0.26),
    new THREE.MeshStandardMaterial({ color: jacketColors[Math.floor(rand() * jacketColors.length)], roughness: 0.9 }),
  );
  torso.position.set(0, 1.28, -0.3);
  torso.rotation.x = 0.18;
  torso.castShadow = true;
  g.add(torso);
  const helmet = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 14, 10),
    new THREE.MeshStandardMaterial({ color: SCOOTER_COLORS[Math.floor(rand() * SCOOTER_COLORS.length)], roughness: 0.35 }),
  );
  helmet.position.set(0, 1.76, -0.18);
  g.add(helmet);

  return g;
}
