/**
 * Compact integer-stream codec shared by the data pipeline (Node) and the
 * game runtime (src/world/codec.ts is the TypeScript twin — keep in sync).
 *
 * Signed ints -> zigzag -> 5-bit chunks, LSB first. Each char carries
 * 5 payload bits; alphabet index >= 32 means "more chunks follow".
 * Alphabet is base64url so encoded strings need no JSON escaping.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));

/** Encode an array of signed integers into a compact string. */
export function encodeInts(ints) {
  let out = '';
  for (let n of ints) {
    let v = n >= 0 ? n * 2 : -n * 2 - 1; // zigzag
    do {
      let chunk = v % 32;
      v = Math.floor(v / 32);
      if (v > 0) chunk += 32; // continuation flag
      out += ALPHABET[chunk];
    } while (v > 0);
  }
  return out;
}

/** Decode a string produced by encodeInts back into signed integers. */
export function decodeInts(str) {
  const out = [];
  let acc = 0;
  let mult = 1;
  for (let i = 0; i < str.length; i++) {
    const idx = INDEX.get(str[i]);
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
 * Encode a polyline/polygon of [x, y] meter coordinates (already relative
 * to some origin) as delta-encoded half-meter integers.
 * First point is absolute, the rest are deltas.
 */
export function encodePoints(points) {
  const ints = [];
  let px = 0;
  let py = 0;
  for (const [x, y] of points) {
    const qx = Math.round(x * 2);
    const qy = Math.round(y * 2);
    ints.push(qx - px, qy - py);
    px = qx;
    py = qy;
  }
  return encodeInts(ints);
}

/** Inverse of encodePoints; returns [[x, y], ...] in meters. */
export function decodePoints(str) {
  const ints = decodeInts(str);
  const pts = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i + 1 < ints.length; i += 2) {
    x += ints[i];
    y += ints[i + 1];
    pts.push([x / 2, y / 2]);
  }
  return pts;
}
