#!/usr/bin/env node
/**
 * SYNTHETIC placeholder map data for offline development/testing only.
 * Generates a small procedural grid city around the spawn point in the
 * exact tile format the game consumes, so the runtime can be verified
 * without network access. Real data comes from fetch-osm + build-tiles
 * and overwrites everything this script writes. Do not commit its output.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeInts, encodePoints } from './lib/codec.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public/data');
const TILE = 1000;
const LAT0 = 25.037;
const LON0 = 121.565;
const MX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const MZ = 110574;
const project = (lat, lon) => [(lon - LON0) * MX, -(lat - LAT0) * MZ];
const [spawnX, spawnZ] = project(25.0333, 121.5608);

let seed = 42;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

const tiles = new Map();
const tile = (tx, tz) => {
  const key = `${tx},${tz}`;
  if (!tiles.has(key)) tiles.set(key, { tx, tz, r: [], b: [], w: [], g: [], v: [] });
  return tiles.get(key);
};
const rel = (pts, tx, tz) => pts.map(([x, z]) => [x - tx * TILE, z - tz * TILE]);

// Grid streets every 120 m over a 4×4 km area around spawn.
const PITCH = 120;
const EXT = 2000;
const x0 = Math.round((spawnX - EXT) / PITCH) * PITCH;
const z0 = Math.round((spawnZ - EXT) / PITCH) * PITCH;
for (let x = x0; x <= spawnX + EXT; x += PITCH) {
  for (let z = z0; z < spawnZ + EXT; z += 500) {
    const tx = Math.floor(x / TILE);
    const tz = Math.floor(z / TILE);
    const cls = Math.round(x / PITCH) % 4 === 0 ? 2 : 6;
    tile(tx, tz).r.push([
      cls, cls === 2 ? 180 : 80, 0,
      encodePoints(rel([[x, z], [x, Math.min(z + 500, spawnZ + EXT)]], tx, tz)),
      ...(cls === 2 ? ['合成大道'] : []),
    ]);
  }
}
for (let z = z0; z <= spawnZ + EXT; z += PITCH) {
  for (let x = x0; x < spawnX + EXT; x += 500) {
    const tx = Math.floor(x / TILE);
    const tz = Math.floor(z / TILE);
    const cls = Math.round(z / PITCH) % 4 === 0 ? 3 : 6;
    tile(tx, tz).r.push([
      cls, cls === 3 ? 140 : 80, 0,
      encodePoints(rel([[x, z], [Math.min(x + 500, spawnX + EXT), z]], tx, tz)),
    ]);
  }
}
// Buildings in blocks.
for (let bx = x0; bx < spawnX + EXT; bx += PITCH) {
  for (let bz = z0; bz < spawnZ + EXT; bz += PITCH) {
    for (let i = 0; i < 3; i++) {
      const w = 18 + rand() * 30;
      const d = 18 + rand() * 30;
      const cx = bx + 25 + rand() * (PITCH - 50);
      const cz = bz + 25 + rand() * (PITCH - 50);
      const h = Math.round(9 + rand() * rand() * 90);
      const type = h > 45 ? 2 : 1;
      const tx = Math.floor(cx / TILE);
      const tz = Math.floor(cz / TILE);
      const ring = [
        [cx - w / 2, cz - d / 2], [cx + w / 2, cz - d / 2],
        [cx + w / 2, cz + d / 2], [cx - w / 2, cz + d / 2],
      ];
      const ints = [h, type];
      let px = 0, py = 0;
      for (const [x, z] of ring) {
        const qx = Math.round((x - tx * TILE) * 2);
        const qy = Math.round((z - tz * TILE) * 2);
        ints.push(qx - px, qy - py);
        px = qx; py = qy;
      }
      tile(tx, tz).b.push(encodeInts(ints));
    }
  }
}
// Fake 101 + a park + a river strip.
{
  const [lx, lz] = project(25.0339, 121.5645);
  const tx = Math.floor(lx / TILE);
  const tz = Math.floor(lz / TILE);
  const s = 30;
  const ring = [[lx - s, lz - s], [lx + s, lz - s], [lx + s, lz + s], [lx - s, lz + s]];
  const ints = [508, 6];
  let px = 0, py = 0;
  for (const [x, z] of ring) {
    const qx = Math.round((x - tx * TILE) * 2);
    const qy = Math.round((z - tz * TILE) * 2);
    ints.push(qx - px, qy - py);
    px = qx; py = qy;
  }
  tile(tx, tz).b.push(encodeInts(ints));
  tile(tx, tz).g.push(encodePoints(rel(
    [[lx - 300, lz + 150], [lx - 60, lz + 150], [lx - 60, lz + 320], [lx - 300, lz + 320]], tx, tz)));
  tile(tx - 2, tz).w.push(encodePoints(rel(
    [[lx - 2100, lz - 900], [lx - 1500, lz - 900], [lx - 1500, lz + 900], [lx - 2100, lz + 900]],
    tx - 2, tz)));
}

rmSync(join(OUT, 'tiles'), { recursive: true, force: true });
mkdirSync(join(OUT, 'tiles'), { recursive: true });
const list = [];
for (const t of tiles.values()) {
  writeFileSync(join(OUT, 'tiles', `${t.tx}_${t.tz}.json`),
    JSON.stringify({ r: t.r, b: t.b, w: t.w, g: t.g, v: t.v }));
  list.push([t.tx, t.tz]);
}
const [lx, lz] = project(25.0339, 121.5645);
const boundary = [[
  [spawnX - 2600, spawnZ - 2600], [spawnX + 2600, spawnZ - 2600],
  [spawnX + 2600, spawnZ + 2600], [spawnX - 2600, spawnZ + 2600],
]];
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify({
  version: 1,
  generated: 'synthetic',
  attribution: 'Synthetic test data (not OpenStreetMap)',
  origin: { lat: LAT0, lon: LON0 },
  tileSize: TILE,
  tiles: list,
  boundary: boundary.map((r) => encodePoints(r)),
  landmarks: [{ name: '台北101（合成）', x: Math.round(lx), z: Math.round(lz), h: 508 }],
  spawn: { lat: 25.0333, lon: 121.5608, heading: Math.PI / 2 },
  stats: { roadKm: 0, buildings: 0, tiles: list.length },
}));
console.log(`synthetic data: ${list.length} tiles around spawn (${spawnX.toFixed(0)}, ${spawnZ.toFixed(0)})`);
