/**
 * Shared world constants.
 *
 * The city is a regular street grid (a nod to Taipei's grid-like districts
 * such as Xinyi). Roads run along grid lines; blocks between roads hold
 * buildings. Units are meters.
 */

/** Distance between parallel road centerlines. */
export const PITCH = 80;
/** Road width (two lanes each way plus scooter space at the curb). */
export const ROAD_W = 18;
/** Buildable block size between two roads. */
export const BLOCK = PITCH - ROAD_W;
/** Roads exist at -GRID*PITCH .. +GRID*PITCH on both axes. */
export const GRID = 3;
/** Half-extent of the playable area; the player is clamped inside. */
export const WORLD_HALF = GRID * PITCH + 44;

/** Lane offsets from road centerline (right-hand traffic, Taiwan). */
export const CAR_LANE = 4.4;
export const SCOOTER_LANE = 7.2;

/** All road centerline coordinates on one axis. */
export function roadLines(): number[] {
  const lines: number[] = [];
  for (let i = -GRID; i <= GRID; i++) lines.push(i * PITCH);
  return lines;
}

/** Deterministic pseudo-random generator so the city is stable per seed. */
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
