import * as THREE from 'three';
import { TILE_KEEP_RADIUS, TILE_LOAD_RADIUS, hash01 } from '../config';
import { decodeInts, decodePoints } from './codec';
import { isSuppressedBuilding } from './landmarks';

/**
 * Streaming real-scale Taipei map.
 *
 * The city is baked offline from OpenStreetMap data into 1 km tiles
 * (public/data/tiles/<tx>_<tz>.json, see scripts/build-tiles.mjs).
 * Tiles near the player are fetched, turned into merged BufferGeometry
 * (roads, buildings, water, green areas) and unloaded when far away.
 * Parsed tile data is cached a bit longer for the minimap, traffic AI
 * and building collision.
 *
 * Map data © OpenStreetMap contributors (ODbL).
 */

export interface RoadPiece {
  cls: number; // 0 motorway … 7 living street, 8 link, 9 runway
  width: number; // meters
  oneway: number; // 0 both, 1 forward only, 2 reverse only
  name?: string;
  pts: number[]; // flat [x, z, x, z, …] world meters
  cum: number[]; // cumulative length at each point
  len: number;
}

export interface BuildingFoot {
  h: number;
  type: number;
  pts: number[]; // flat [x, z, …]
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
}

export interface TileData {
  tx: number;
  tz: number;
  roads: RoadPiece[];
  buildings: BuildingFoot[];
  water: number[][];
  green: number[][];
  waterLines: { width: number; pts: number[] }[];
  hash: Map<string, BuildingFoot[]>;
}

export interface Landmark {
  name: string;
  x: number;
  z: number;
  h: number;
}

interface Manifest {
  tileSize: number;
  tiles: [number, number][];
  boundary: string[];
  landmarks: Landmark[];
  attribution: string;
  stats: { roadKm: number; buildings: number; tiles: number };
}

const DATA_BASE = `${import.meta.env.BASE_URL}data/`;
const HASH_CELL = 50;

// ---------------------------------------------------------------- materials
let shared: {
  road: THREE.Material;
  marking: THREE.Material;
  wall: THREE.Material;
  roof: THREE.Material;
  water: THREE.Material;
  green: THREE.Material;
} | null = null;

function facadeTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#e8e6e1';
  g.fillRect(0, 0, 256, 256);
  // Window grid: 8 columns × 8 floors per texture tile (~14 m).
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const lit = hash01(col * 3.1, row * 7.7);
      g.fillStyle = lit > 0.82 ? '#b8c9d4' : lit > 0.45 ? '#5d6d78' : '#46525c';
      g.fillRect(col * 32 + 6, row * 32 + 7, 20, 18);
    }
    g.fillStyle = 'rgba(0,0,0,0.14)';
    g.fillRect(0, row * 32 + 30, 256, 2); // floor slab line
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function materials() {
  if (!shared) {
    shared = {
      road: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96 }),
      marking: new THREE.MeshBasicMaterial({ vertexColors: true }),
      wall: new THREE.MeshStandardMaterial({
        map: facadeTexture(),
        vertexColors: true,
        roughness: 0.85,
        side: THREE.DoubleSide,
      }),
      roof: new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.95,
        side: THREE.DoubleSide,
      }),
      water: new THREE.MeshStandardMaterial({
        color: 0x2e5f7e,
        roughness: 0.25,
        metalness: 0.1,
        side: THREE.DoubleSide,
      }),
      green: new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 1,
        side: THREE.DoubleSide,
      }),
    };
  }
  return shared;
}

// ---------------------------------------------------------------- geometry
const ROAD_COLORS = [
  0x363b42, 0x3a3f46, 0x41454c, 0x464a51, 0x4b4f56, 0x52565d, 0x565b62, 0x5e636a, 0x3a3f46,
  0x2e3238,
];
const BUILDING_PALETTES: number[][] = [
  [0xb8b0a4, 0xa89e90, 0xc4bcb0, 0x9d968c], // generic
  [0xc9b8a3, 0xbfae9c, 0xd2c2ae, 0xb3a58f, 0xc7a68e], // residential
  [0x9fb4c0, 0x8fa8b8, 0xb2c2cc, 0x93a3ad], // commercial / office glass
  [0xd8d2c4, 0xcac2b0, 0xe0dacb], // public
  [0xa8a49c, 0x98948c, 0xb4b0a6], // industrial
  [0xb5502f, 0xa84828, 0xc05a34], // temple
  [0x5f8f7d], // landmark (Taipei 101 green glass)
];

class GeometryBuilder {
  pos: number[] = [];
  norm: number[] = [];
  col: number[] = [];
  uv: number[] = [];
  private color = new THREE.Color();

  tri(
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    n: [number, number, number],
    hex: number,
    uv?: [number, number][],
  ): void {
    this.color.setHex(hex);
    for (const [i, p] of [a, b, c].entries()) {
      this.pos.push(p[0], p[1], p[2]);
      this.norm.push(n[0], n[1], n[2]);
      this.col.push(this.color.r, this.color.g, this.color.b);
      if (uv) this.uv.push(uv[i][0], uv[i][1]);
    }
  }

  quad(
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    n: [number, number, number],
    hex: number,
    uv?: [number, number][],
  ): void {
    // a-b-c-d around the quad.
    this.tri(a, b, c, n, hex, uv && [uv[0], uv[1], uv[2]]);
    this.tri(a, c, d, n, hex, uv && [uv[0], uv[2], uv[3]]);
  }

  build(withUv = false): THREE.BufferGeometry | null {
    if (!this.pos.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.norm, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (withUv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.computeBoundingSphere();
    return geo;
  }
}

/** Flat ribbon along a polyline (roads, water lines, markings). */
function ribbon(
  gb: GeometryBuilder,
  pts: number[],
  width: number,
  y: number,
  hex: number,
  dash?: { on: number; off: number },
): void {
  const n = pts.length / 2;
  if (n < 2) return;
  const half = width / 2;
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const x = pts[i * 2];
    const z = pts[i * 2 + 1];
    const px = pts[Math.max(0, i - 1) * 2];
    const pz = pts[Math.max(0, i - 1) * 2 + 1];
    const nx = pts[Math.min(n - 1, i + 1) * 2];
    const nz = pts[Math.min(n - 1, i + 1) * 2 + 1];
    let dx = nx - px;
    let dz = nz - pz;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    // Perpendicular (right side when facing along +dir with y up).
    const rx = -dz;
    const rz = dx;
    left.push([x - rx * half, z - rz * half]);
    right.push([x + rx * half, z + rz * half]);
  }
  const up: [number, number, number] = [0, 1, 0];
  let dist = 0;
  for (let i = 1; i < n; i++) {
    const segLen = Math.hypot(pts[i * 2] - pts[(i - 1) * 2], pts[i * 2 + 1] - pts[(i - 1) * 2 + 1]);
    if (dash) {
      // Subdivide the segment into dash pieces.
      let s = 0;
      while (s < segLen) {
        const phase = (dist + s) % (dash.on + dash.off);
        const step = Math.min(segLen - s, phase < dash.on ? dash.on - phase : dash.off - (phase - dash.on));
        if (phase < dash.on && step > 0.05) {
          const t0 = s / segLen;
          const t1 = (s + step) / segLen;
          const lerp = (a: [number, number], b: [number, number], t: number): [number, number, number] => [
            a[0] + (b[0] - a[0]) * t,
            y,
            a[1] + (b[1] - a[1]) * t,
          ];
          gb.quad(
            lerp(left[i - 1], left[i], t0),
            lerp(right[i - 1], right[i], t0),
            lerp(right[i - 1], right[i], t1),
            lerp(left[i - 1], left[i], t1),
            up,
            hex,
          );
        }
        s += Math.max(step, 0.05);
      }
    } else {
      gb.quad(
        [left[i - 1][0], y, left[i - 1][1]],
        [right[i - 1][0], y, right[i - 1][1]],
        [right[i][0], y, right[i][1]],
        [left[i][0], y, left[i][1]],
        up,
        hex,
      );
    }
    dist += segLen;
  }
}

/** Triangulated flat polygons (water, green, roofs, boundary). */
function flatPolygons(
  gb: GeometryBuilder,
  polys: number[][],
  y: number,
  hexFor: (pts: number[]) => number,
): void {
  const up: [number, number, number] = [0, 1, 0];
  for (const pts of polys) {
    const contour: THREE.Vector2[] = [];
    for (let i = 0; i + 1 < pts.length; i += 2) contour.push(new THREE.Vector2(pts[i], pts[i + 1]));
    if (contour.length < 3) continue;
    let faces: number[][];
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, []);
    } catch {
      continue;
    }
    const hex = hexFor(pts);
    for (const f of faces) {
      const p = (idx: number): [number, number, number] => [pts[idx * 2], y, pts[idx * 2 + 1]];
      gb.tri(p(f[0]), p(f[1]), p(f[2]), up, hex);
    }
  }
}

function buildTileMesh(data: TileData): THREE.Group {
  const mats = materials();
  const group = new THREE.Group();

  // Roads + center-line markings on major roads.
  const roadGb = new GeometryBuilder();
  const markGb = new GeometryBuilder();
  for (const road of data.roads) {
    const y = 0.1 - road.cls * 0.008;
    ribbon(roadGb, road.pts, road.width, y, ROAD_COLORS[road.cls] ?? 0x4b4f56);
    if (road.cls <= 4 && road.width >= 9) {
      ribbon(markGb, road.pts, 0.22, y + 0.015, road.cls <= 2 ? 0xd8b84a : 0xc9ced4, {
        on: 3,
        off: 4.5,
      });
    }
  }
  const roadGeo = roadGb.build();
  if (roadGeo) {
    const mesh = new THREE.Mesh(roadGeo, mats.road);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  const markGeo = markGb.build();
  if (markGeo) group.add(new THREE.Mesh(markGeo, mats.marking));

  // Water + green areas.
  const waterGb = new GeometryBuilder();
  flatPolygons(waterGb, data.water, 0.04, () => 0xffffff);
  for (const line of data.waterLines) ribbon(waterGb, line.pts, line.width, 0.035, 0xffffff);
  const waterGeo = waterGb.build();
  if (waterGeo) group.add(new THREE.Mesh(waterGeo, mats.water));

  const greenGb = new GeometryBuilder();
  flatPolygons(greenGb, data.green, 0.025, (pts) => {
    const r = hash01(pts[0], pts[1]);
    return r > 0.6 ? 0x4a6b45 : r > 0.3 ? 0x55784e : 0x3f6040;
  });
  const greenGeo = greenGb.build();
  if (greenGeo) {
    const mesh = new THREE.Mesh(greenGeo, mats.green);
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  // Buildings: extruded footprints, textured walls + flat roofs.
  const wallGb = new GeometryBuilder();
  const roofGb = new GeometryBuilder();
  for (const b of data.buildings) {
    const palette = BUILDING_PALETTES[b.type] ?? BUILDING_PALETTES[0];
    const hex = palette[Math.floor(hash01(b.cx, b.cz) * palette.length) % palette.length];
    const n = b.pts.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x1 = b.pts[i * 2];
      const z1 = b.pts[i * 2 + 1];
      const x2 = b.pts[j * 2];
      const z2 = b.pts[j * 2 + 1];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const edgeLen = Math.hypot(dx, dz);
      if (edgeLen < 0.3) continue;
      // Outward normal: perpendicular pointing away from the centroid.
      let nx = dz / edgeLen;
      let nz = -dx / edgeLen;
      const mx = (x1 + x2) / 2 - b.cx;
      const mz = (z1 + z2) / 2 - b.cz;
      if (nx * mx + nz * mz < 0) {
        nx = -nx;
        nz = -nz;
      }
      const u = edgeLen / 14;
      const v = b.h / 14;
      wallGb.quad(
        [x1, 0, z1],
        [x2, 0, z2],
        [x2, b.h, z2],
        [x1, b.h, z1],
        [nx, 0, nz],
        hex,
        [
          [0, 0],
          [u, 0],
          [u, v],
          [0, v],
        ],
      );
    }
    const roofHex = b.type === 6 ? 0x4a7263 : hash01(b.cz, b.cx) > 0.75 ? 0x7a5a4a : 0x6b655c;
    flatPolygons(roofGb, [b.pts], b.h, () => roofHex);
  }
  const wallGeo = wallGb.build(true);
  if (wallGeo) {
    const mesh = new THREE.Mesh(wallGeo, mats.wall);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = 'buildings';
    group.add(mesh);
  }
  const roofGeo = roofGb.build();
  if (roofGeo) {
    const mesh = new THREE.Mesh(roofGeo, mats.roof);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

// ---------------------------------------------------------------- manager
export class TileManager {
  readonly group = new THREE.Group();
  manifest: Manifest | null = null;
  private tileSet = new Set<string>();
  private dataCache = new Map<string, TileData>();
  private meshes = new Map<string, THREE.Group>();
  private loading = new Set<string>();
  private queue: string[] = [];
  private tileSize = 1000;

  constructor(private scene: THREE.Scene) {
    scene.add(this.group);
  }

  get landmarks(): Landmark[] {
    return this.manifest?.landmarks ?? [];
  }

  get loadedMeshCount(): number {
    return this.meshes.size;
  }

  /** Fetch the manifest, build ground, preload tiles around the spawn. */
  async init(
    spawnX: number,
    spawnZ: number,
    onProgress: (done: number, total: number) => void,
  ): Promise<void> {
    const res = await fetch(`${DATA_BASE}manifest.json`);
    if (!res.ok) throw new Error(`manifest fetch failed: HTTP ${res.status}`);
    this.manifest = (await res.json()) as Manifest;
    this.tileSize = this.manifest.tileSize || 1000;
    for (const [tx, tz] of this.manifest.tiles) this.tileSet.add(`${tx},${tz}`);
    this.buildGround();

    const near = this.tilesWithin(spawnX, spawnZ, 1150);
    let done = 0;
    onProgress(0, near.length);
    await Promise.all(
      near.map(async (key) => {
        const data = await this.loadTileData(key);
        if (data && !this.meshes.has(key)) {
          const mesh = buildTileMesh(data);
          this.meshes.set(key, mesh);
          this.group.add(mesh);
        }
        onProgress(++done, near.length);
      }),
    );
  }

  private buildGround(): void {
    // Outer ground (New Taipei / mountains / sea backdrop) + city base.
    const outer = new THREE.Mesh(
      new THREE.PlaneGeometry(90000, 90000),
      new THREE.MeshStandardMaterial({ color: 0x5d6d57, roughness: 1 }),
    );
    outer.rotation.x = -Math.PI / 2;
    outer.position.set(0, -0.08, -5000);
    outer.receiveShadow = true;
    this.group.add(outer);

    if (this.manifest) {
      const gb = new GeometryBuilder();
      const rings = this.manifest.boundary.map((s) => decodePoints(s, 0, 0));
      flatPolygons(gb, rings, 0, () => 0x7c8072);
      const geo = gb.build();
      if (geo) {
        const mesh = new THREE.Mesh(
          geo,
          new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: 1,
            side: THREE.DoubleSide,
          }),
        );
        mesh.receiveShadow = true;
        this.group.add(mesh);
      }
    }
  }

  private tilesWithin(x: number, z: number, radius: number): string[] {
    const out: { key: string; d: number }[] = [];
    const minTx = Math.floor((x - radius) / this.tileSize);
    const maxTx = Math.floor((x + radius) / this.tileSize);
    const minTz = Math.floor((z - radius) / this.tileSize);
    const maxTz = Math.floor((z + radius) / this.tileSize);
    for (let tx = minTx; tx <= maxTx; tx++) {
      for (let tz = minTz; tz <= maxTz; tz++) {
        const key = `${tx},${tz}`;
        if (!this.tileSet.has(key)) continue;
        const cx = tx * this.tileSize + this.tileSize / 2;
        const cz = tz * this.tileSize + this.tileSize / 2;
        const d = Math.hypot(cx - x, cz - z);
        if (d <= radius + this.tileSize * 0.71) out.push({ key, d });
      }
    }
    return out.sort((a, b) => a.d - b.d).map((o) => o.key);
  }

  private async loadTileData(key: string): Promise<TileData | null> {
    const cached = this.dataCache.get(key);
    if (cached) return cached;
    if (this.loading.has(key)) return null;
    this.loading.add(key);
    try {
      const [tx, tz] = key.split(',').map(Number);
      const res = await fetch(`${DATA_BASE}tiles/${tx}_${tz}.json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await res.json();
      const data = parseTile(tx, tz, this.tileSize, raw);
      this.dataCache.set(key, data);
      return data;
    } catch {
      // Missing/broken tile: remember as empty so we don't retry forever.
      const [tx, tz] = key.split(',').map(Number);
      const empty: TileData = {
        tx, tz, roads: [], buildings: [], water: [], green: [], waterLines: [], hash: new Map(),
      };
      this.dataCache.set(key, empty);
      return empty;
    } finally {
      this.loading.delete(key);
    }
  }

  /** Per-frame streaming: queue near tiles, build a few, unload far ones. */
  update(playerPos: THREE.Vector3): void {
    if (!this.manifest) return;
    const { x, z } = playerPos;

    for (const key of this.tilesWithin(x, z, TILE_LOAD_RADIUS)) {
      if (!this.meshes.has(key) && !this.loading.has(key) && !this.queue.includes(key)) {
        if (this.dataCache.has(key)) this.queue.push(key);
        else void this.loadTileData(key).then(() => this.queue.push(key));
      }
    }
    // Build queued meshes within a small time budget, nearest first.
    this.queue.sort((a, b) => this.keyDist(a, x, z) - this.keyDist(b, x, z));
    const deadline = performance.now() + 7;
    while (this.queue.length && performance.now() < deadline) {
      const key = this.queue.shift()!;
      if (this.meshes.has(key)) continue;
      const data = this.dataCache.get(key);
      if (!data) continue;
      if (this.keyDist(key, x, z) > TILE_KEEP_RADIUS) continue;
      const mesh = buildTileMesh(data);
      this.meshes.set(key, mesh);
      this.group.add(mesh);
    }

    // Unload far meshes; evict far parsed data beyond a cache cap.
    for (const [key, mesh] of this.meshes) {
      const d = this.keyDist(key, x, z);
      if (d > TILE_KEEP_RADIUS) {
        this.group.remove(mesh);
        mesh.traverse((o) => {
          if (o instanceof THREE.Mesh) o.geometry.dispose();
        });
        this.meshes.delete(key);
      } else {
        const cast = d < 520;
        mesh.traverse((o) => {
          if (o.name === 'buildings') (o as THREE.Mesh).castShadow = cast;
        });
      }
    }
    if (this.dataCache.size > 90) {
      const sorted = [...this.dataCache.keys()].sort(
        (a, b) => this.keyDist(b, x, z) - this.keyDist(a, x, z),
      );
      for (const key of sorted.slice(0, this.dataCache.size - 90)) {
        if (!this.meshes.has(key)) this.dataCache.delete(key);
      }
    }
  }

  private keyDist(key: string, x: number, z: number): number {
    const [tx, tz] = key.split(',').map(Number);
    return Math.hypot(tx * this.tileSize + this.tileSize / 2 - x, tz * this.tileSize + this.tileSize / 2 - z);
  }

  /** Parsed tiles whose centers are within radius (minimap / traffic). */
  tilesNear(x: number, z: number, radius: number): TileData[] {
    const out: TileData[] = [];
    for (const key of this.tilesWithin(x, z, radius)) {
      const data = this.dataCache.get(key);
      if (data) out.push(data);
    }
    return out;
  }

  /** Road pieces of class <= maxCls with any point within radius. */
  roadsNear(x: number, z: number, radius: number, maxCls: number): RoadPiece[] {
    const out: RoadPiece[] = [];
    const r2 = (radius + 400) * (radius + 400);
    for (const data of this.tilesNear(x, z, radius + this.tileSize)) {
      for (const road of data.roads) {
        if (road.cls > maxCls) continue;
        for (let i = 0; i + 1 < road.pts.length; i += 2) {
          const dx = road.pts[i] - x;
          const dz = road.pts[i + 1] - z;
          if (dx * dx + dz * dz < r2) {
            out.push(road);
            break;
          }
        }
      }
    }
    return out;
  }

  /** Name of the nearest named major road within ~30 m, if any. */
  nearestRoadName(x: number, z: number): string | null {
    let best: string | null = null;
    let bestD = 32;
    for (const road of this.roadsNear(x, z, 60, 4)) {
      if (!road.name) continue;
      for (let i = 2; i + 1 < road.pts.length; i += 2) {
        const d = pointSegDist(x, z, road.pts[i - 2], road.pts[i - 1], road.pts[i], road.pts[i + 1]);
        if (d < bestD) {
          bestD = d;
          best = road.name;
        }
      }
    }
    return best;
  }

  /**
   * Circle-vs-building-AABB push-out. Mutates pos; returns true on hit.
   * Only buildings in the spatial hash cells around the player are tested.
   */
  collide(pos: THREE.Vector3, r: number): boolean {
    let hit = false;
    const gx = Math.floor(pos.x / HASH_CELL);
    const gz = Math.floor(pos.z / HASH_CELL);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const cellX = (gx + dx) * HASH_CELL;
        const cellZ = (gz + dz) * HASH_CELL;
        const tx = Math.floor(cellX / this.tileSize);
        const tz = Math.floor(cellZ / this.tileSize);
        const data = this.dataCache.get(`${tx},${tz}`);
        if (!data) continue;
        const list = data.hash.get(`${gx + dx},${gz + dz}`);
        if (!list) continue;
        for (const b of list) {
          if (pos.x < b.minX - r || pos.x > b.maxX + r || pos.z < b.minZ - r || pos.z > b.maxZ + r)
            continue;
          const pushLeft = pos.x - (b.minX - r);
          const pushRight = b.maxX + r - pos.x;
          const pushBack = pos.z - (b.minZ - r);
          const pushFwd = b.maxZ + r - pos.z;
          const min = Math.min(pushLeft, pushRight, pushBack, pushFwd);
          if (min === pushLeft) pos.x = b.minX - r;
          else if (min === pushRight) pos.x = b.maxX + r;
          else if (min === pushBack) pos.z = b.minZ - r;
          else pos.z = b.maxZ + r;
          hit = true;
        }
      }
    }
    return hit;
  }
}

function pointSegDist(
  px: number, pz: number, ax: number, az: number, bx: number, bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

// ---------------------------------------------------------------- parsing
function parseTile(tx: number, tz: number, tileSize: number, raw: any): TileData {
  const ox = tx * tileSize;
  const oz = tz * tileSize;
  const roads: RoadPiece[] = [];
  for (const entry of raw.r ?? []) {
    const [cls, widthDm, oneway, encoded, name] = entry;
    const pts = decodePoints(encoded, ox, oz);
    if (pts.length < 4) continue;
    const cum = [0];
    for (let i = 2; i + 1 < pts.length; i += 2) {
      cum.push(cum[cum.length - 1] + Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]));
    }
    roads.push({
      cls,
      width: widthDm / 10,
      oneway,
      name: name || undefined,
      pts,
      cum,
      len: cum[cum.length - 1],
    });
  }

  const buildings: BuildingFoot[] = [];
  const hash = new Map<string, BuildingFoot[]>();
  for (const encoded of raw.b ?? []) {
    const ints = decodeInts(encoded);
    if (ints.length < 8) continue;
    const h = ints[0];
    const type = ints[1];
    const pts: number[] = [];
    let x = 0;
    let z = 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let sx = 0, sz = 0;
    for (let i = 2; i + 1 < ints.length; i += 2) {
      x += ints[i];
      z += ints[i + 1];
      const wx = ox + x / 2;
      const wz = oz + z / 2;
      pts.push(wx, wz);
      sx += wx;
      sz += wz;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    }
    if (pts.length < 6) continue;
    const count = pts.length / 2;
    // Landmark models replace their generic massing (see landmarks.ts).
    if (isSuppressedBuilding(sx / count, sz / count, h)) continue;
    const foot: BuildingFoot = {
      h, type, pts, minX, maxX, minZ, maxZ, cx: sx / count, cz: sz / count,
    };
    buildings.push(foot);
    for (let gx = Math.floor(minX / HASH_CELL); gx <= Math.floor(maxX / HASH_CELL); gx++) {
      for (let gz = Math.floor(minZ / HASH_CELL); gz <= Math.floor(maxZ / HASH_CELL); gz++) {
        const key = `${gx},${gz}`;
        let list = hash.get(key);
        if (!list) hash.set(key, (list = []));
        list.push(foot);
      }
    }
  }

  return {
    tx,
    tz,
    roads,
    buildings,
    water: (raw.w ?? []).map((s: string) => decodePoints(s, ox, oz)),
    green: (raw.g ?? []).map((s: string) => decodePoints(s, ox, oz)),
    waterLines: (raw.v ?? []).map((e: [number, string]) => ({
      width: e[0] / 10,
      pts: decodePoints(e[1], ox, oz),
    })),
    hash,
  };
}
