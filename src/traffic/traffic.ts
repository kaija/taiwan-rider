import * as THREE from 'three';
import type { RoadPiece, TileManager } from '../world/tiles';

/**
 * Ambient traffic on the real road network: cars, yellow taxis and
 * scooters (some with delivery boxes) drive along OSM road polylines
 * near the player, keeping to the right-hand lane, respecting one-ways,
 * and picking a connecting road at each piece end. Simplified model:
 * no traffic lights or lane changes; vehicles brake for the player and
 * for a slower vehicle directly ahead on the same piece.
 */

const TARGET_COUNT = 36;
const CLASS_SPEED = [17, 16, 14, 12, 10, 8, 7, 5, 12, 0]; // m/s by road class
const CAR_COLORS = [0xd8d8d8, 0x2a2d31, 0x8a929c, 0x3c5a78, 0x7a2e2e, 0xe8e4da, 0x4a5d4f];

interface Vehicle {
  group: THREE.Group;
  road: RoadPiece;
  dir: 1 | -1; // travel direction along the polyline
  dist: number; // meters along polyline from its start (in travel terms: see posAt)
  speed: number;
  targetSpeed: number;
  laneOffset: number; // meters right of centerline
  kind: 'car' | 'taxi' | 'scooter';
}

export class Traffic {
  readonly group = new THREE.Group();
  private vehicles: Vehicle[] = [];
  private spawnTimer = 0;

  constructor(private tiles: TileManager) {}

  update(dt: number, playerPos: THREE.Vector3): void {
    // Despawn far vehicles, top up near the player.
    this.vehicles = this.vehicles.filter((v) => {
      const d = v.group.position.distanceTo(playerPos);
      if (d > 850) {
        this.group.remove(v.group);
        return false;
      }
      return true;
    });
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = 0.4;
      let guard = 0;
      while (this.vehicles.length < TARGET_COUNT && guard++ < 6) {
        if (!this.trySpawn(playerPos)) break;
      }
    }

    for (const v of this.vehicles) this.step(v, dt, playerPos);
  }

  private trySpawn(playerPos: THREE.Vector3): boolean {
    const roads = this.tiles.roadsNear(playerPos.x, playerPos.z, 620, 6);
    if (!roads.length) return false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const road = roads[Math.floor(Math.random() * roads.length)];
      if (road.len < 40) continue;
      const dir: 1 | -1 = road.oneway === 1 ? 1 : road.oneway === 2 ? -1 : Math.random() < 0.5 ? 1 : -1;
      const dist = Math.random() * road.len;
      const p = this.posAt(road, dir, dist);
      const d = Math.hypot(p.x - playerPos.x, p.z - playerPos.z);
      if (d < 180 || d > 650) continue;
      const roll = Math.random();
      const kind = roll < 0.45 ? 'scooter' : roll < 0.62 ? 'taxi' : 'car';
      const group = kind === 'scooter' ? buildScooter() : buildCar(kind === 'taxi');
      const v: Vehicle = {
        group,
        road,
        dir,
        dist,
        speed: CLASS_SPEED[road.cls] * 0.7,
        targetSpeed: CLASS_SPEED[road.cls] * (0.85 + Math.random() * 0.3),
        laneOffset: kind === 'scooter' ? road.width / 2 - 1.1 : road.width / 4,
        kind,
      };
      this.place(v);
      this.vehicles.push(v);
      this.group.add(group);
      return true;
    }
    return false;
  }

  /** Position + heading at `dist` meters travelled along road in direction dir. */
  private posAt(road: RoadPiece, dir: 1 | -1, dist: number): { x: number; z: number; dx: number; dz: number } {
    const s = dir === 1 ? dist : road.len - dist;
    const clamped = Math.max(0, Math.min(road.len, s));
    let i = 1;
    while (i < road.cum.length - 1 && road.cum[i] < clamped) i++;
    const segLen = road.cum[i] - road.cum[i - 1] || 1;
    const t = (clamped - road.cum[i - 1]) / segLen;
    const ax = road.pts[(i - 1) * 2];
    const az = road.pts[(i - 1) * 2 + 1];
    const bx = road.pts[i * 2];
    const bz = road.pts[i * 2 + 1];
    let dx = (bx - ax) / segLen;
    let dz = (bz - az) / segLen;
    if (dir === -1) {
      dx = -dx;
      dz = -dz;
    }
    return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, dx, dz };
  }

  private place(v: Vehicle): void {
    const p = this.posAt(v.road, v.dir, v.dist);
    // Right-hand traffic: offset to the right of travel direction.
    const rx = -p.dz;
    const rz = p.dx;
    v.group.position.set(p.x + rx * v.laneOffset, 0, p.z + rz * v.laneOffset);
    v.group.rotation.y = Math.atan2(p.dx, p.dz);
  }

  private step(v: Vehicle, dt: number, playerPos: THREE.Vector3): void {
    // Desired speed: class speed, braking for player / vehicle ahead.
    let desired = Math.min(v.targetSpeed, CLASS_SPEED[v.road.cls] * 1.15);
    const pos = v.group.position;
    const p = this.posAt(v.road, v.dir, v.dist);
    const toPlayerX = playerPos.x - pos.x;
    const toPlayerZ = playerPos.z - pos.z;
    const playerDist = Math.hypot(toPlayerX, toPlayerZ);
    if (playerDist < 16 && toPlayerX * p.dx + toPlayerZ * p.dz > 0) {
      desired = Math.min(desired, Math.max(0, (playerDist - 6) * 0.9));
    }
    for (const other of this.vehicles) {
      if (other === v || other.road !== v.road || other.dir !== v.dir) continue;
      const gap = other.dist - v.dist;
      if (gap > 0 && gap < 13) desired = Math.min(desired, other.speed * (gap / 13));
    }
    v.speed += THREE.MathUtils.clamp(desired - v.speed, -9 * dt, 3.2 * dt);
    v.dist += v.speed * dt;

    if (v.dist >= v.road.len) {
      if (!this.continueAtEnd(v)) {
        // Dead end / no connection: turn around if legal, else respawn far.
        if (v.road.oneway === 0) {
          v.dir = v.dir === 1 ? -1 : 1;
          v.dist = 0;
          v.speed = Math.min(v.speed, 3);
        } else {
          v.dist = v.road.len;
          v.speed = 0;
          v.group.position.y = -50; // hide; despawn sweep will remove it
          v.group.position.x += 5000;
        }
      }
    }
    this.place(v);
  }

  /** At a piece end, pick a connecting road piece and switch onto it. */
  private continueAtEnd(v: Vehicle): boolean {
    const end = this.posAt(v.road, v.dir, v.road.len);
    const candidates = this.tiles.roadsNear(end.x, end.z, 30, 6);
    let best: { road: RoadPiece; dir: 1 | -1; score: number } | null = null;
    for (const road of candidates) {
      if (road.len < 25) continue;
      const starts: { dir: 1 | -1; x: number; z: number }[] = [];
      if (road.oneway !== 2) starts.push({ dir: 1, x: road.pts[0], z: road.pts[1] });
      if (road.oneway !== 1)
        starts.push({ dir: -1, x: road.pts[road.pts.length - 2], z: road.pts[road.pts.length - 1] });
      for (const s of starts) {
        if (road === v.road && s.dir === v.dir) continue;
        const gap = Math.hypot(s.x - end.x, s.z - end.z);
        if (gap > 16) continue;
        const head = this.posAt(road, s.dir, Math.min(18, road.len));
        const dot = head.dx * end.dx + head.dz * end.dz;
        if (dot < -0.35) continue; // no hairpins into oncoming lanes
        const score = dot + Math.random() * 0.55 - gap * 0.01 + (road.cls <= 3 ? 0.15 : 0);
        if (!best || score > best.score) best = { road, dir: s.dir, score };
      }
    }
    if (!best) return false;
    v.road = best.road;
    v.dir = best.dir;
    v.dist = 0;
    v.targetSpeed = CLASS_SPEED[best.road.cls] * (0.85 + Math.random() * 0.3);
    v.laneOffset = v.kind === 'scooter' ? best.road.width / 2 - 1.1 : best.road.width / 4;
    return true;
  }
}

// ---------------------------------------------------------------- models
function buildCar(taxi: boolean): THREE.Group {
  const group = new THREE.Group();
  const color = taxi ? 0xf2c230 : CAR_COLORS[Math.floor(Math.random() * CAR_COLORS.length)];
  const paint = new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.25 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1d2126, roughness: 0.85 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x2c3e4a, roughness: 0.2, metalness: 0.4 });

  const body = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.55, 4.4), paint);
  body.position.y = 0.55;
  body.castShadow = true;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.52, 2.2), glass);
  cabin.position.set(0, 1.05, -0.15);
  cabin.castShadow = true;
  group.add(body, cabin);
  if (taxi) {
    const sign = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.16, 0.3),
      new THREE.MeshStandardMaterial({ color: 0xfff6d8, emissive: 0xffe9a3, emissiveIntensity: 0.5 }),
    );
    sign.position.set(0, 1.42, -0.15);
    group.add(sign);
  }
  const wheelGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.24, 12);
  for (const [x, z] of [[-0.82, 1.45], [0.82, 1.45], [-0.82, -1.45], [0.82, -1.45]]) {
    const w = new THREE.Mesh(wheelGeo, dark);
    w.rotation.z = Math.PI / 2;
    w.position.set(x, 0.33, z);
    group.add(w);
  }
  const lightGeo = new THREE.BoxGeometry(0.34, 0.14, 0.06);
  const headMat = new THREE.MeshStandardMaterial({ color: 0xfff2c4, emissive: 0xffe9a3, emissiveIntensity: 0.7 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0xff2a2a, emissive: 0xcc1111, emissiveIntensity: 0.6 });
  for (const x of [-0.6, 0.6]) {
    const h = new THREE.Mesh(lightGeo, headMat);
    h.position.set(x, 0.62, 2.21);
    const t = new THREE.Mesh(lightGeo, tailMat);
    t.position.set(x, 0.68, -2.21);
    group.add(h, t);
  }
  return group;
}

function buildScooter(): THREE.Group {
  const group = new THREE.Group();
  const colors = [0x3a6ea5, 0xc62f3b, 0xe8e4da, 0x2a2d31, 0x4a7a5d, 0xd88f2e];
  const paint = new THREE.MeshStandardMaterial({
    color: colors[Math.floor(Math.random() * colors.length)],
    roughness: 0.45,
  });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1d2126, roughness: 0.85 });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.5, 1.5), paint);
  body.position.set(0, 0.55, -0.1);
  body.castShadow = true;
  const shield = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.75, 0.12), paint);
  shield.position.set(0, 0.85, 0.62);
  shield.rotation.x = 0.25;
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.12, 0.8), dark);
  seat.position.set(0, 0.86, -0.35);
  group.add(body, shield, seat);

  // Rider: torso + helmet.
  const jacket = new THREE.MeshStandardMaterial({
    color: colors[Math.floor(Math.random() * colors.length)],
    roughness: 0.85,
  });
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.62, 0.26), jacket);
  torso.position.set(0, 1.28, -0.3);
  torso.rotation.x = 0.18;
  torso.castShadow = true;
  const helmet = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 14, 10),
    new THREE.MeshStandardMaterial({ color: 0xf2f4f6, roughness: 0.3 }),
  );
  helmet.position.set(0, 1.76, -0.22);
  group.add(torso, helmet);

  // Delivery box on some scooters — very Taipei.
  if (Math.random() < 0.4) {
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.55, 0.55),
      new THREE.MeshStandardMaterial({ color: Math.random() < 0.5 ? 0xe85d75 : 0x2e9e6b, roughness: 0.7 }),
    );
    box.position.set(0, 1.05, -0.95);
    box.castShadow = true;
    group.add(box);
  }

  const wheelGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.12, 12);
  for (const z of [0.72, -0.72]) {
    const w = new THREE.Mesh(wheelGeo, dark);
    w.rotation.z = Math.PI / 2;
    w.position.set(0, 0.28, z);
    group.add(w);
  }
  return group;
}
