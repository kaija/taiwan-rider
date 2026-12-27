#!/usr/bin/env node
/**
 * Build compact map tiles for the game from cached OpenStreetMap data.
 *
 * Input:  raw Overpass responses in the cache dir (see fetch-osm.mjs).
 * Output: public/data/manifest.json + public/data/tiles/<tx>_<tz>.json
 *         1 km × 1 km tiles, coordinates projected to local meters
 *         (equirectangular around 25.037, 121.565; +x east, +z south,
 *         so north is -z) and delta-encoded at half-meter precision.
 *
 * Map data © OpenStreetMap contributors, ODbL.
 *
 * Usage: node scripts/build-tiles.mjs
 * Env:   OSM_CACHE_DIR (default ~/workspace/projects/taipei-rider-data-cache)
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeInts, encodePoints } from './lib/codec.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR =
  process.env.OSM_CACHE_DIR || join(homedir(), 'workspace/projects/taipei-rider-data-cache');
const OUT_DIR = join(ROOT, 'public/data');
const TILE = 1000;

// --- projection -------------------------------------------------------------
const LAT0 = 25.037;
const LON0 = 121.565;
const MX = 111320 * Math.cos((LAT0 * Math.PI) / 180); // meters per degree lon
const MZ = 110574; // meters per degree lat
const project = (lat, lon) => [(lon - LON0) * MX, -(lat - LAT0) * MZ];

// --- load + merge cache -----------------------------------------------------
function loadCache() {
  if (!existsSync(CACHE_DIR)) {
    console.error(`Cache dir not found: ${CACHE_DIR}\nRun scripts/fetch-osm.mjs first.`);
    process.exit(1);
  }
  const nodes = new Map();
  const ways = new Map();
  const relations = new Map();
  let files = 0;
  for (const f of readdirSync(CACHE_DIR)) {
    if (!f.endsWith('.json')) continue;
    files++;
    const data = JSON.parse(readFileSync(join(CACHE_DIR, f), 'utf8'));
    for (const el of data.elements) {
      if (el.type === 'node') {
        if (!nodes.has(el.id)) nodes.set(el.id, [el.lat, el.lon]);
      } else if (el.type === 'way') {
        const prev = ways.get(el.id);
        if (!prev || (!prev.tags && el.tags)) ways.set(el.id, el);
      } else if (el.type === 'relation') {
        const prev = relations.get(el.id);
        if (!prev || (!prev.tags && el.tags)) relations.set(el.id, el);
      }
    }
  }
  console.log(
    `cache: ${files} files, ${nodes.size} nodes, ${ways.size} ways, ${relations.size} relations`,
  );
  return { nodes, ways, relations };
}

const { nodes, ways, relations } = loadCache();

function wayPoints(way) {
  const pts = [];
  for (const id of way.nodes || []) {
    const n = nodes.get(id);
    if (!n) continue;
    const p = project(n[0], n[1]);
    const last = pts[pts.length - 1];
    if (!last || Math.abs(last[0] - p[0]) > 0.01 || Math.abs(last[1] - p[1]) > 0.01) pts.push(p);
  }
  return pts;
}

/** Stitch relation member ways (by node id) into rings; returns point rings. */
function relationRings(rel, roles) {
  const segs = [];
  for (const m of rel.members || []) {
    if (m.type !== 'way' || !roles.includes(m.role || 'outer')) continue;
    const w = ways.get(m.ref);
    if (w && w.nodes && w.nodes.length >= 2) segs.push([...w.nodes]);
  }
  const rings = [];
  while (segs.length) {
    let ring = segs.pop();
    let grew = true;
    while (grew && ring[0] !== ring[ring.length - 1]) {
      grew = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (s[0] === ring[ring.length - 1]) ring = ring.concat(s.slice(1));
        else if (s[s.length - 1] === ring[ring.length - 1]) ring = ring.concat(s.reverse().slice(1));
        else if (s[s.length - 1] === ring[0]) ring = s.concat(ring.slice(1));
        else if (s[0] === ring[0]) ring = s.reverse().concat(ring.slice(1));
        else continue;
        segs.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (ring.length >= 4) {
      const pts = [];
      for (const id of ring) {
        const n = nodes.get(id);
        if (n) pts.push(project(n[0], n[1]));
      }
      if (pts.length >= 4) rings.push(pts);
    }
  }
  return rings;
}

// --- geometry helpers -------------------------------------------------------
function simplify(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let maxD = 0;
    let maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      let d;
      if (len2 === 0) d = Math.hypot(px - ax, py - ay);
      else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
        d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      }
      if (d > maxD) {
        maxD = d;
        maxI = i;
      }
    }
    if (maxD > tol && maxI > 0) {
      keep[maxI] = 1;
      stack.push([a, maxI], [maxI, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

function simplifyRing(pts, tol, maxPts = 64) {
  let ring = pts;
  if (ring.length > 1) {
    const [fx, fy] = ring[0];
    const [lx, ly] = ring[ring.length - 1];
    if (Math.hypot(fx - lx, fy - ly) < 0.5) ring = ring.slice(0, -1);
  }
  let t = tol;
  let out = simplify([...ring, ring[0]], t).slice(0, -1);
  while (out.length > maxPts && t < 40) {
    t *= 1.6;
    out = simplify([...ring, ring[0]], t).slice(0, -1);
  }
  return out;
}

function ringAreaCentroid(pts) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    const cross = x1 * y2 - x2 * y1;
    a += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  a /= 2;
  if (Math.abs(a) < 1e-6) {
    const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    return { area: 0, cx: mx, cy: my };
  }
  return { area: Math.abs(a), cx: cx / (6 * a), cy: cy / (6 * a) };
}

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Sutherland–Hodgman clip of a polygon to an axis-aligned rect. */
function clipRect(pts, minX, minY, maxX, maxY) {
  const edges = [
    [(p) => p[0] >= minX, (a, b) => intersect(a, b, 'x', minX)],
    [(p) => p[0] <= maxX, (a, b) => intersect(a, b, 'x', maxX)],
    [(p) => p[1] >= minY, (a, b) => intersect(a, b, 'y', minY)],
    [(p) => p[1] <= maxY, (a, b) => intersect(a, b, 'y', maxY)],
  ];
  function intersect(a, b, axis, v) {
    const i = axis === 'x' ? 0 : 1;
    const t = (v - a[i]) / (b[i] - a[i] || 1e-9);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  let poly = pts;
  for (const [inside, cut] of edges) {
    if (!poly.length) break;
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i];
      const prev = poly[(i + poly.length - 1) % poly.length];
      if (inside(cur)) {
        if (!inside(prev)) out.push(cut(prev, cur));
        out.push(cur);
      } else if (inside(prev)) {
        out.push(cut(prev, cur));
      }
    }
    poly = out;
  }
  return poly;
}

const hash01 = (x, y) => {
  let h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return h - Math.floor(h);
};

// --- boundary ---------------------------------------------------------------
let boundaryRings = [];
for (const rel of relations.values()) {
  const t = rel.tags || {};
  if (t.boundary === 'administrative' && t.admin_level === '4' && /臺北|台北/.test(t.name || '')) {
    boundaryRings = relationRings(rel, ['outer', '']);
    console.log(`boundary: ${t.name}, ${boundaryRings.length} outer ring(s)`);
    break;
  }
}
if (!boundaryRings.length) {
  console.error('Taipei boundary relation not found in cache.');
  process.exit(1);
}

// Rasterize boundary at 100 m for fast inside tests; dilate for road margin.
const CELL = 100;
const insideCells = new Set();
{
  let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  for (const ring of boundaryRings)
    for (const [x, y] of ring) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  for (let gx = Math.floor(minX / CELL); gx <= Math.floor(maxX / CELL); gx++) {
    for (let gy = Math.floor(minY / CELL); gy <= Math.floor(maxY / CELL); gy++) {
      const x = gx * CELL + CELL / 2;
      const y = gy * CELL + CELL / 2;
      if (boundaryRings.some((r) => pointInRing(x, y, r))) insideCells.add(`${gx},${gy}`);
    }
  }
  console.log(`boundary extent x ${minX.toFixed(0)}..${maxX.toFixed(0)}, z ${minY.toFixed(0)}..${maxY.toFixed(0)}`);
}
const inCity = (x, y) => insideCells.has(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`);
function nearCity(x, y, cells) {
  const gx = Math.floor(x / CELL);
  const gy = Math.floor(y / CELL);
  for (let dx = -cells; dx <= cells; dx++)
    for (let dy = -cells; dy <= cells; dy++)
      if (insideCells.has(`${gx + dx},${gy + dy}`)) return true;
  return false;
}

// --- tile accumulator -------------------------------------------------------
const tiles = new Map();
function tile(tx, tz) {
  const key = `${tx},${tz}`;
  let t = tiles.get(key);
  if (!t) {
    t = { tx, tz, r: [], b: [], w: [], g: [], v: [] };
    tiles.set(key, t);
  }
  return t;
}
const rel = (pts, tx, tz) => pts.map(([x, y]) => [x - tx * TILE, y - tz * TILE]);

/** Split a polyline at tile grid lines; yields [tx, tz, piecePoints]. */
function* splitByTiles(pts) {
  let piece = [pts[0]];
  const flush = function* () {
    if (piece.length >= 2) {
      const mid = piece[Math.floor(piece.length / 2)];
      yield [Math.floor(mid[0] / TILE), Math.floor(mid[1] / TILE), piece];
    }
  };
  for (let i = 1; i < pts.length; i++) {
    let [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    // Walk the segment, cutting wherever it crosses a tile boundary.
    let guard = 0;
    while (guard++ < 8) {
      const txA = Math.floor(ax / TILE);
      const tzA = Math.floor(ay / TILE);
      if (txA === Math.floor(bx / TILE) && tzA === Math.floor(by / TILE)) break;
      let t = 1;
      if (bx > ax) t = Math.min(t, ((txA + 1) * TILE - ax) / (bx - ax));
      if (bx < ax) t = Math.min(t, (txA * TILE - ax) / (bx - ax));
      if (by > ay) t = Math.min(t, ((tzA + 1) * TILE - ay) / (by - ay));
      if (by < ay) t = Math.min(t, (tzA * TILE - ay) / (by - ay));
      t = Math.max(0.0001, Math.min(0.9999, t));
      const cx = ax + (bx - ax) * t;
      const cy = ay + (by - ay) * t;
      piece.push([cx, cy]);
      yield* flush();
      piece = [[cx, cy]];
      ax = cx;
      ay = cy;
    }
    piece.push([bx, by]);
  }
  yield* flush();
}

const pieceLength = (pts) => {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
};

// --- roads ------------------------------------------------------------------
const ROAD_CLASS = {
  motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4,
  unclassified: 5, residential: 6, living_street: 7,
};
const ROAD_WIDTH = [24, 22, 18, 14, 11, 8, 7, 5, 7, 45]; // by class code (8=link, 9=runway)
const stats = { roadKm: 0, roadKmByClass: {}, buildings: 0, waterPolys: 0, greenPolys: 0, landmarks: [] };

function addRoad(pts, cls, width, oneway, name) {
  for (const [tx, tz, piece] of splitByTiles(pts)) {
    const len = pieceLength(piece);
    if (len < 4) continue;
    const mid = piece[Math.floor(piece.length / 2)];
    if (!nearCity(mid[0], mid[1], 12)) continue; // keep bridges/approaches ≤1.2 km out
    const entry = [cls, Math.round(width * 10), oneway, encodePoints(rel(piece, tx, tz))];
    if (name) entry.push(name);
    tile(tx, tz).r.push(entry);
    stats.roadKm += len / 1000;
    stats.roadKmByClass[cls] = (stats.roadKmByClass[cls] || 0) + len / 1000;
  }
}

for (const way of ways.values()) {
  const t = way.tags || {};
  if (t.aeroway === 'runway') {
    const pts = wayPoints(way);
    if (pts.length >= 2) addRoad(simplify(pts, 2), 9, parseFloat(t.width) || 45, 1, null);
    continue;
  }
  const hw = t.highway;
  if (!hw) continue;
  let cls = ROAD_CLASS[hw];
  if (cls === undefined) {
    if (hw.endsWith('_link')) cls = 8;
    else continue;
  }
  let pts = wayPoints(way);
  if (pts.length < 2) continue;
  pts = simplify(pts, cls <= 3 ? 1.5 : 2.5);
  let width = parseFloat(t.width);
  if (!width && t.lanes) width = parseInt(t.lanes, 10) * 3.25 + 1.5;
  if (!width || Number.isNaN(width)) width = ROAD_WIDTH[cls];
  width = Math.max(3.5, Math.min(40, width));
  let oneway = 0;
  if (['yes', '1', 'true'].includes(t.oneway)) oneway = 1;
  else if (t.oneway === '-1') oneway = 2;
  else if (cls === 0 || cls === 8 || t.junction === 'roundabout') oneway = 1;
  const name = cls <= 3 && t.name ? t.name : null;
  addRoad(pts, cls, width, oneway, name);
}
console.log(`roads: ${stats.roadKm.toFixed(0)} km`, stats.roadKmByClass);

// --- water / green polygons -------------------------------------------------
function addPolygonLayer(rings, layer, tol) {
  for (const ring of rings) {
    const { area, cx, cy } = ringAreaCentroid(ring);
    if (area < 80 || !nearCity(cx, cy, 15)) continue;
    const simp = simplifyRing(ring, area > 1e6 ? tol * 2 : tol, 220);
    if (simp.length < 3) continue;
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    for (const [x, y] of simp) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    for (let tx = Math.floor(minX / TILE); tx <= Math.floor(maxX / TILE); tx++) {
      for (let tz = Math.floor(minY / TILE); tz <= Math.floor(maxY / TILE); tz++) {
        const clipped = clipRect(simp, tx * TILE, tz * TILE, (tx + 1) * TILE, (tz + 1) * TILE);
        if (clipped.length < 3 || ringAreaCentroid(clipped).area < 40) continue;
        tile(tx, tz)[layer].push(encodePoints(rel(clipped, tx, tz)));
      }
    }
    if (layer === 'w') stats.waterPolys++;
    else stats.greenPolys++;
  }
}

const isWater = (t) => t.natural === 'water' || t.waterway === 'riverbank';
const isGreen = (t) =>
  ['park', 'pitch', 'garden', 'nature_reserve'].includes(t.leisure) ||
  ['forest', 'grass', 'meadow', 'recreation_ground', 'cemetery', 'village_green'].includes(t.landuse) ||
  ['wood', 'grassland', 'scrub'].includes(t.natural) ||
  t.aeroway === 'aerodrome';

for (const way of ways.values()) {
  const t = way.tags || {};
  if (isWater(t) || isGreen(t)) {
    const pts = wayPoints(way);
    if (pts.length >= 4) addPolygonLayer([pts], isWater(t) ? 'w' : 'g', isWater(t) ? 3 : 4);
  } else if (['river', 'stream', 'canal'].includes(t.waterway)) {
    let pts = wayPoints(way);
    if (pts.length < 2) continue;
    pts = simplify(pts, 4);
    const width = t.waterway === 'river' ? 36 : t.waterway === 'canal' ? 12 : 7;
    for (const [tx, tz, piece] of splitByTiles(pts)) {
      if (pieceLength(piece) < 6) continue;
      const mid = piece[Math.floor(piece.length / 2)];
      if (!nearCity(mid[0], mid[1], 15)) continue;
      tile(tx, tz).v.push([width * 10, encodePoints(rel(piece, tx, tz))]);
    }
  }
}
for (const relObj of relations.values()) {
  const t = relObj.tags || {};
  if (isWater(t) || isGreen(t)) {
    addPolygonLayer(relationRings(relObj, ['outer', '']), isWater(t) ? 'w' : 'g', isWater(t) ? 3 : 4);
  }
}
console.log(`water polygons: ${stats.waterPolys}, green polygons: ${stats.greenPolys}`);

// --- buildings --------------------------------------------------------------
function buildingTypeHeight(t, area, cx, cy) {
  const b = t.building || '';
  let type = 0;
  if (['residential', 'apartments', 'house', 'detached', 'terrace', 'dormitory', 'bungalow'].includes(b)) type = 1;
  else if (['commercial', 'office', 'retail', 'hotel', 'supermarket', 'kiosk'].includes(b)) type = 2;
  else if (['school', 'university', 'hospital', 'public', 'government', 'civic', 'kindergarten', 'college'].includes(b)) type = 3;
  else if (['industrial', 'warehouse', 'factory', 'hangar'].includes(b)) type = 4;
  else if (['temple', 'church', 'mosque', 'religious', 'shrine', 'cathedral', 'chapel'].includes(b) || t.amenity === 'place_of_worship') type = 5;

  let height = parseFloat(t.height);
  if (!height && t['building:levels']) height = parseFloat(t['building:levels']) * 3.3;
  const name = t.name || t['name:en'] || '';
  if (/101/.test(name) && /台北|臺北|Taipei/i.test(name)) {
    type = 6;
    if (!height || height < 400) height = 508;
  }
  if (!height || Number.isNaN(height)) {
    const r = hash01(cx, cy);
    if (type === 1) height = area < 200 ? 7 + r * 6 : 12 + r * 20;
    else if (type === 2) height = 14 + r * 34;
    else if (type === 3) height = 10 + r * 14;
    else if (type === 4) height = 8 + r * 7;
    else if (type === 5) height = 8 + r * 9;
    else if (area < 150) height = 8 + r * 7;
    else if (area < 600) height = 12 + r * 14;
    else if (area < 2000) height = 18 + r * 24;
    else height = 24 + r * 36;
  }
  return { type, height: Math.max(3, Math.min(508, Math.round(height))), name };
}

function addBuilding(ring, t) {
  const { area, cx, cy } = ringAreaCentroid(ring);
  if (!inCity(cx, cy) && !nearCity(cx, cy, 2)) return;
  const { type, height, name } = buildingTypeHeight(t, area, cx, cy);
  if (area < 18 && height < 20) return; // sheds, guard booths…
  const simp = simplifyRing(ring, 1.2, 48);
  if (simp.length < 3) return;
  const tx = Math.floor(cx / TILE);
  const tz = Math.floor(cy / TILE);
  const ints = [height, type];
  let px = 0;
  let py = 0;
  for (const [x, y] of simp) {
    const qx = Math.round((x - tx * TILE) * 2);
    const qy = Math.round((y - tz * TILE) * 2);
    ints.push(qx - px, qy - py);
    px = qx;
    py = qy;
  }
  tile(tx, tz).b.push(encodeInts(ints));
  stats.buildings++;
  if (name && (height >= 90 || type === 6)) {
    stats.landmarks.push({ name, x: Math.round(cx), z: Math.round(cy), h: height });
  }
}

for (const way of ways.values()) {
  const t = way.tags || {};
  if (!t.building || t.building === 'roof') continue;
  const pts = wayPoints(way);
  if (pts.length >= 4) addBuilding(pts, t);
}
for (const relObj of relations.values()) {
  const t = relObj.tags || {};
  if (!t.building || t.building === 'roof') continue;
  for (const ring of relationRings(relObj, ['outer', 'outline', ''])) addBuilding(ring, t);
}
console.log(`buildings: ${stats.buildings}`);

// --- sanity checks ----------------------------------------------------------
const checks = [
  ['Taipei 101 landmark', stats.landmarks.some((l) => /101/.test(l.name))],
  ['landmarks found', stats.landmarks.length],
];
for (const [label, lat, lon] of [
  ['Taipei Main Station area roads', 25.0478, 121.517],
  ['Ximending area roads', 25.0421, 121.5072],
  ['Songshan Airport runway', 25.0694, 121.5525],
]) {
  const [x, y] = project(lat, lon);
  const t = tiles.get(`${Math.floor(x / TILE)},${Math.floor(y / TILE)}`);
  const near = t ? t.r.length : 0;
  checks.push([`${label} (road pieces in tile: ${near})`, near > 0]);
}
for (const [label, ok] of checks) console.log(`check ${label}: ${ok}`);

// --- write output -----------------------------------------------------------
rmSync(join(OUT_DIR, 'tiles'), { recursive: true, force: true });
mkdirSync(join(OUT_DIR, 'tiles'), { recursive: true });

const tileList = [];
let totalBytes = 0;
for (const t of [...tiles.values()].sort((a, b) => a.tz - b.tz || a.tx - b.tx)) {
  if (!t.r.length && !t.b.length && !t.w.length && !t.g.length && !t.v.length) continue;
  const json = JSON.stringify({ r: t.r, b: t.b, w: t.w, g: t.g, v: t.v });
  writeFileSync(join(OUT_DIR, 'tiles', `${t.tx}_${t.tz}.json`), json);
  totalBytes += json.length;
  tileList.push([t.tx, t.tz]);
}

const boundarySimplified = boundaryRings.map((r) => encodePoints(simplifyRing(r, 25, 900)));
const manifest = {
  version: 1,
  generated: new Date().toISOString().slice(0, 10),
  attribution: 'Map data © OpenStreetMap contributors (ODbL)',
  origin: { lat: LAT0, lon: LON0 },
  tileSize: TILE,
  tiles: tileList,
  boundary: boundarySimplified,
  landmarks: stats.landmarks.sort((a, b) => b.h - a.h).slice(0, 40),
  // Spawn on Xinyi Rd. Sec. 5 just west of Taipei 101, heading east.
  spawn: { lat: 25.0333, lon: 121.5608, heading: Math.PI / 2 },
  stats: {
    roadKm: Math.round(stats.roadKm),
    buildings: stats.buildings,
    waterPolygons: stats.waterPolys,
    greenPolygons: stats.greenPolys,
    tiles: tileList.length,
  },
};
writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest));
totalBytes += JSON.stringify(manifest).length;
console.log(
  `tiles: ${tileList.length}, total data ${(totalBytes / 1e6).toFixed(2)} MB, ` +
    `roads ${stats.roadKm.toFixed(0)} km, buildings ${stats.buildings}`,
);
