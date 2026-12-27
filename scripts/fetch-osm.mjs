#!/usr/bin/env node
/**
 * Fetch Taipei City map data from the Overpass API into a local cache.
 *
 * Raw responses are cached OUTSIDE the repo (default:
 * ~/workspace/projects/taipei-rider-data-cache/) and are never committed;
 * scripts/build-tiles.mjs turns them into the compact tiles in public/data/.
 *
 * Queries are chunked into grid cells and run sequentially with a polite
 * delay, retrying on 429/504. Re-running skips cells already cached, so an
 * interrupted download resumes where it left off.
 *
 * Usage: node scripts/fetch-osm.mjs [--force]
 * Env:   OVERPASS_URL (default https://overpass-api.de/api/interpreter)
 *        OSM_CACHE_DIR (default ~/workspace/projects/taipei-rider-data-cache)
 */
import { existsSync, mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const OVERPASS_URL = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
const CACHE_DIR =
  process.env.OSM_CACHE_DIR || join(homedir(), 'workspace/projects/taipei-rider-data-cache');
const FORCE = process.argv.includes('--force');

// Taipei City bounding box (slightly padded; build-tiles clips to the
// administrative boundary, which also keeps the river bridges).
const BBOX = { s: 24.955, w: 121.45, n: 25.215, e: 121.67 };

const ROAD_TYPES =
  'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|' +
  'motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cells(step) {
  const out = [];
  for (let lat = BBOX.s; lat < BBOX.n - 1e-9; lat += step) {
    for (let lon = BBOX.w; lon < BBOX.e - 1e-9; lon += step) {
      out.push({
        s: +lat.toFixed(4),
        w: +lon.toFixed(4),
        n: +Math.min(lat + step, BBOX.n).toFixed(4),
        e: +Math.min(lon + step, BBOX.e).toFixed(4),
      });
    }
  }
  return out;
}

const bb = (c) => `(${c.s},${c.w},${c.n},${c.e})`;

/** Buildings are the densest layer: small cells (~2.2 km). */
function buildingQuery(c) {
  return `[out:json][timeout:240];
(
  way["building"]${bb(c)};
  relation["building"]${bb(c)};
);
out body;
>;
out skel qt;`;
}

/** Roads + water + green areas + runways: larger cells (~5.5 km). */
function landscapeQuery(c) {
  const b = bb(c);
  return `[out:json][timeout:240];
(
  way["highway"~"^(${ROAD_TYPES})$"]${b};
  way["natural"="water"]${b};
  relation["natural"="water"]${b};
  way["waterway"="riverbank"]${b};
  relation["waterway"="riverbank"]${b};
  way["waterway"~"^(river|stream|canal)$"]${b};
  way["leisure"~"^(park|pitch|garden|nature_reserve)$"]${b};
  relation["leisure"~"^(park|nature_reserve)$"]${b};
  way["landuse"~"^(forest|grass|meadow|recreation_ground|cemetery|village_green)$"]${b};
  relation["landuse"~"^(forest|grass|meadow|recreation_ground|cemetery)$"]${b};
  way["natural"~"^(wood|grassland|scrub)$"]${b};
  relation["natural"~"^(wood|grassland|scrub)$"]${b};
  way["aeroway"~"^(runway|aerodrome)$"]${b};
  relation["aeroway"="aerodrome"]${b};
);
out body;
>;
out skel qt;`;
}

/** Taipei City administrative boundary (for clipping + ground extent). */
function boundaryQuery() {
  return `[out:json][timeout:240];
relation["boundary"="administrative"]["admin_level"="4"]["name"~"臺北|台北"];
out body;
>;
out skel qt;`;
}

async function fetchQuery(name, query) {
  const file = join(CACHE_DIR, `${name}.json`);
  if (!FORCE && existsSync(file) && statSync(file).size > 100) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(parsed.elements)) {
        console.log(`  cache hit ${name} (${parsed.elements.length} elements)`);
        return;
      }
    } catch {
      /* corrupt cache: refetch */
    }
  }
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const res = await fetch(OVERPASS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'taiwan-rider-game/0.2 (open-source hobby game; OSM data pipeline)',
        },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(300_000),
      });
      if (res.status === 429 || res.status === 504 || res.status === 502) {
        const wait = Math.min(120, 15 * attempt);
        console.log(`  ${name}: HTTP ${res.status}, retry in ${wait}s (attempt ${attempt})`);
        await sleep(wait * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const text = await res.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.elements)) throw new Error('unexpected Overpass response');
      writeFileSync(file, text);
      console.log(
        `  fetched ${name}: ${parsed.elements.length} elements, ${(text.length / 1e6).toFixed(1)} MB`,
      );
      return;
    } catch (err) {
      if (attempt === 6) throw err;
      const wait = Math.min(120, 10 * attempt);
      console.log(`  ${name}: ${err.message}, retry in ${wait}s (attempt ${attempt})`);
      await sleep(wait * 1000);
    }
  }
}

async function main() {
  mkdirSync(CACHE_DIR, { recursive: true });
  console.log(`Overpass: ${OVERPASS_URL}\nCache:    ${CACHE_DIR}`);

  console.log('Boundary…');
  await fetchQuery('boundary', boundaryQuery());
  await sleep(2000);

  const landCells = cells(0.05);
  console.log(`Landscape (roads/water/green): ${landCells.length} cells`);
  for (const [i, c] of landCells.entries()) {
    console.log(`[${i + 1}/${landCells.length}] landscape ${c.s},${c.w}`);
    await fetchQuery(`landscape_${c.s}_${c.w}`, landscapeQuery(c));
    await sleep(2000);
  }

  const bCells = cells(0.02);
  console.log(`Buildings: ${bCells.length} cells`);
  for (const [i, c] of bCells.entries()) {
    console.log(`[${i + 1}/${bCells.length}] buildings ${c.s},${c.w}`);
    await fetchQuery(`buildings_${c.s}_${c.w}`, buildingQuery(c));
    await sleep(2000);
  }
  console.log('Done. Now run: node scripts/build-tiles.mjs');
}

main().catch((err) => {
  console.error('fetch-osm failed:', err.message);
  process.exit(1);
});
