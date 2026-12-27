/**
 * Compact integer-stream codec — TypeScript twin of scripts/lib/codec.mjs.
 * Keep the two in sync: the data pipeline encodes, the game decodes.
 *
 * Signed ints -> zigzag -> 5-bit chunks, LSB first. Each char carries
 * 5 payload bits; alphabet index >= 32 means "more chunks follow".
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const INDEX = new Map([...ALPHABET].map((c, i) => [c, i] as const));

/** Decode a string produced by the pipeline's encodeInts. */
export function decodeInts(str: string): number[] {
  const out: number[] = [];
  let acc = 0;
  let mult = 1;
  for (let i = 0; i < str.length; i++) {
    const idx = INDEX.get(str[i]) ?? 0;
    acc += (idx % 32) * mult;
    if (idx >= 32) {
      mult *= 32;
    } else {
      out.push(acc % 2 === 0 ? acc / 2 : -(acc + 1) / 2);
      acc = 0;
      mult = 1;
    }
  }
  return out;
}

/**
 * Decode delta-encoded half-meter points relative to (originX, originZ).
 * Returns flat [x0, z0, x1, z1, ...] world coordinates.
 */
export function decodePoints(str: string, originX: number, originZ: number): number[] {
  const ints = decodeInts(str);
  const pts: number[] = new Array(ints.length);
  let x = 0;
  let z = 0;
  for (let i = 0; i + 1 < ints.length; i += 2) {
    x += ints[i];
    z += ints[i + 1];
    pts[i] = originX + x / 2;
    pts[i + 1] = originZ + z / 2;
  }
  return pts;
}
