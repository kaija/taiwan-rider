/**
 * World constants for the real-scale Taipei map.
 *
 * Coordinates are local meters from an equirectangular projection around
 * (25.037, 121.565): +x east, +z south, so north is -z (matching the
 * rider heading convention: heading 0 = south, PI = north, PI/2 = east).
 * Map data © OpenStreetMap contributors (ODbL), baked into 1 km tiles
 * under public/data/ by scripts/build-tiles.mjs.
 */

export const LAT0 = 25.037;
export const LON0 = 121.565;
const MX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const MZ = 110574;

/** Project lat/lon to world [x, z] meters. */
export function project(lat: number, lon: number): [number, number] {
  return [(lon - LON0) * MX, -(lat - LAT0) * MZ];
}

/** Spawn on Xinyi Rd. Sec. 5 just west of Taipei 101, heading east. */
const [spawnX, spawnZ] = project(25.0333, 121.5608);
export const SPAWN = { x: spawnX, z: spawnZ, heading: Math.PI / 2 };

export interface Landmark { name: string; x: number; z: number; heading: number }
/** Quick-travel spots on major roads, keys 1-7 / tap a chip. Heading: 0=south, PI=north, PI/2=east. */
const spot=(name:string,lat:number,lon:number,heading:number):Landmark=>{const [x,z]=project(lat,lon);return{name,x,z,heading}};
export const LANDMARKS: Landmark[] = [
  spot('台北101',25.0333,121.5608,Math.PI/2),
  spot('台北車站',25.0463,121.5175,Math.PI/2),
  spot('西門町',25.0423,121.5078,Math.PI/2),
  spot('大稻埕',25.0555,121.5102,Math.PI),
  spot('士林夜市',25.0877,121.5246,Math.PI),
  spot('饒河夜市',25.0505,121.5770,Math.PI/2),
  spot('北投',25.1358,121.5035,Math.PI),
];

/** Hard clamp roughly covering Taipei City plus its river bridges. */
export const CITY_BOUNDS = { minX: -13000, maxX: 12000, minZ: -21000, maxZ: 10000 };

/** Tile streaming radii (meters from player to tile center). */
export const TILE_LOAD_RADIUS = 1700;
export const TILE_KEEP_RADIUS = 2600;

/** Deterministic pseudo-random generator, stable per seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Small deterministic hash of a position, in [0, 1). */
export function hash01(x: number, z: number): number {
  const h = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return h - Math.floor(h);
}
