import * as THREE from 'three';
import { project } from '../config';

/**
 * Recognizable procedural models of Taipei's famous landmark buildings,
 * placed at their real OpenStreetMap positions (footprint centroids from
 * the OSM cache; Miramar wheel and Dazhi Bridge arch from the mall /
 * bridge geometry). Original low-poly geometry and colors only — no
 * logos or signage. Generic extruded massing that overlaps a landmark
 * is suppressed in tiles.ts via isSuppressedBuilding().
 *
 * Each landmark merges into a single vertex-colored mesh (the Ferris
 * wheel rotor is separate so it can turn). Models are always loaded
 * (there are few) and distance-culled beyond the fog.
 */

// ------------------------------------------------------------------ parts
type Mat4 = THREE.Matrix4;
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

function mat(
  x = 0, y = 0, z = 0,
  ry = 0, rx = 0, rz = 0,
  sx = 1, sy = 1, sz = 1,
): Mat4 {
  _e.set(rx, ry, rz);
  _q.setFromEuler(_e);
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    _q.clone(),
    new THREE.Vector3(sx, sy, sz),
  );
}

/** Collects transformed, colored geometries and merges them into one. */
class Parts {
  private items: { geo: THREE.BufferGeometry; hex: number }[] = [];

  add(geo: THREE.BufferGeometry, hex: number, m?: Mat4): this {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (m) g = g.clone().applyMatrix4(m);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    this.items.push({ geo: g, hex });
    return this;
  }

  box(w: number, h: number, d: number, hex: number, x = 0, y = 0, z = 0, ry = 0, rz = 0): this {
    return this.add(new THREE.BoxGeometry(w, h, d), hex, mat(x, y, z, ry, 0, rz));
  }

  cyl(
    rTop: number, rBot: number, h: number, seg: number, hex: number,
    x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0,
  ): this {
    return this.add(new THREE.CylinderGeometry(rTop, rBot, h, seg), hex, mat(x, y, z, ry, rx, rz));
  }

  cone(r: number, h: number, seg: number, hex: number, x = 0, y = 0, z = 0, ry = 0): this {
    return this.add(new THREE.ConeGeometry(r, h, seg), hex, mat(x, y, z, ry));
  }

  sphere(
    r: number, hex: number, x = 0, y = 0, z = 0,
    sx = 1, sy = 1, sz = 1, wSeg = 24, hSeg = 16,
  ): this {
    return this.add(
      new THREE.SphereGeometry(r, wSeg, hSeg), hex, mat(x, y, z, 0, 0, 0, sx, sy, sz),
    );
  }

  torus(
    r: number, tube: number, hex: number, x = 0, y = 0, z = 0,
    ry = 0, rx = 0, arc = Math.PI * 2, sy = 1,
  ): this {
    return this.add(
      new THREE.TorusGeometry(r, tube, 8, 40, arc), hex, mat(x, y, z, ry, rx, 0, 1, sy, 1),
    );
  }

  /** Cylinder between two points (spokes, hangers, legs). */
  strut(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    r: number, hex: number,
  ): this {
    const a = new THREE.Vector3(ax, ay, az);
    const b = new THREE.Vector3(bx, by, bz);
    const dir = b.clone().sub(a);
    const len = dir.length();
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0), dir.normalize(),
    );
    const m = new THREE.Matrix4().compose(mid, quat, new THREE.Vector3(1, 1, 1));
    return this.add(new THREE.CylinderGeometry(r, r, len, 6), hex, m);
  }

  /** Rectangular frustum (tapered box), base at y. */
  frustum(
    wBot: number, wTop: number, dBot: number, dTop: number, h: number,
    hex: number, x = 0, y = 0, z = 0, ry = 0,
  ): this {
    const b: [number, number][] = [
      [-wBot / 2, -dBot / 2], [wBot / 2, -dBot / 2], [wBot / 2, dBot / 2], [-wBot / 2, dBot / 2],
    ];
    const t: [number, number][] = [
      [-wTop / 2, -dTop / 2], [wTop / 2, -dTop / 2], [wTop / 2, dTop / 2], [-wTop / 2, dTop / 2],
    ];
    const pos: number[] = [];
    const quad = (
      p1: [number, number, number], p2: [number, number, number],
      p3: [number, number, number], p4: [number, number, number],
    ) => pos.push(...p1, ...p2, ...p3, ...p1, ...p3, ...p4);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      quad(
        [b[j][0], 0, b[j][1]], [b[i][0], 0, b[i][1]],
        [t[i][0], h, t[i][1]], [t[j][0], h, t[j][1]],
      );
    }
    quad([-wTop / 2, h, -dTop / 2], [-wTop / 2, h, dTop / 2],
      [wTop / 2, h, dTop / 2], [wTop / 2, h, -dTop / 2]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    return this.add(geo, hex, mat(x, y, z, ry));
  }

  /** Hip roof: rectangle w×d at base y, ridge along x of length ridge. */
  hipRoof(
    w: number, d: number, h: number, ridge: number,
    hex: number, x = 0, y = 0, z = 0, ry = 0,
  ): this {
    const hw = w / 2, hd = d / 2, hr = Math.min(ridge, w) / 2;
    const c: [number, number, number][] = [
      [-hw, 0, -hd], [hw, 0, -hd], [hw, 0, hd], [-hw, 0, hd],
    ];
    const r1: [number, number, number] = [-hr, h, 0];
    const r2: [number, number, number] = [hr, h, 0];
    const pos: number[] = [];
    const tri = (a: number[], b: number[], cc: number[]) => pos.push(...a, ...b, ...cc);
    tri(c[3], c[2], r2); tri(c[3], r2, r1); // south slope
    tri(c[1], c[0], r1); tri(c[1], r1, r2); // north slope
    tri(c[2], c[1], r2); // east hip
    tri(c[0], c[3], r1); // west hip
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    return this.add(geo, hex, mat(x, y, z, ry));
  }

  /** Chinese palace/temple roof: wide eave slab + hip roof + ridge beam. */
  chineseRoof(
    w: number, d: number, h: number, hex: number,
    x = 0, y = 0, z = 0, ry = 0,
  ): this {
    this.box(w, Math.max(0.7, h * 0.12), d, hex, x, y + h * 0.06, z, ry);
    this.hipRoof(w * 0.9, d * 0.88, h * 0.88, w * 0.42, hex, x, y + h * 0.12, z, ry);
    this.box(w * 0.46, h * 0.16, Math.max(1.2, d * 0.07), hex, x, y + h * 1.02, z, ry);
    // Upturned eave corners.
    const cos = Math.cos(ry), sin = Math.sin(ry);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const lx = sx * w * 0.48, lz = sz * d * 0.48;
        this.box(
          w * 0.1, 0.6, d * 0.1, hex,
          x + lx * cos + lz * sin, y + h * 0.22, z - lx * sin + lz * cos,
          ry, sx * 0.5,
        );
      }
    }
    return this;
  }

  build(): THREE.BufferGeometry {
    let total = 0;
    for (const it of this.items) total += it.geo.getAttribute('position').count;
    const pos = new Float32Array(total * 3);
    const norm = new Float32Array(total * 3);
    const col = new Float32Array(total * 3);
    const color = new THREE.Color();
    let off = 0;
    for (const it of this.items) {
      const p = it.geo.getAttribute('position');
      const n = it.geo.getAttribute('normal');
      pos.set(p.array as Float32Array, off * 3);
      norm.set(n.array as Float32Array, off * 3);
      color.setHex(it.hex);
      for (let i = 0; i < p.count; i++) {
        col[(off + i) * 3] = color.r;
        col[(off + i) * 3 + 1] = color.g;
        col[(off + i) * 3 + 2] = color.b;
      }
      off += p.count;
      it.geo.dispose();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeBoundingSphere();
    return geo;
  }
}

const landmarkMaterial = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.82,
  metalness: 0.05,
  side: THREE.DoubleSide,
});

// ------------------------------------------------------------------ defs
interface LandmarkDef {
  name: string;
  lat: number;
  lon: number;
  rotY?: number;
  /** Suppress generic buildings whose centroid is within this radius. */
  suppressR?: number;
  /** Axis-aligned collision half extents (world meters). */
  collide?: { hx: number; hz: number };
  build: (p: Parts) => void;
  /** Optional animated sub-part (Ferris wheel rotor), local coords. */
  rotor?: { build: (p: Parts) => void; x: number; y: number; z: number; speed: number };
}

const DEFS: LandmarkDef[] = [
  {
    // Taipei 101 — 8 flared segments, green-teal glass, spire, mall podium.
    name: '台北101', lat: 25.033946, lon: 121.564609, suppressR: 85,
    collide: { hx: 62, hz: 58 },
    build: (p) => {
      const glass = 0x3d7a68, glass2 = 0x458573, band = 0x2c5a4e;
      p.box(128, 24, 48, 0x8a8f8c, 0, 12, 54); // mall podium (south)
      p.box(118, 18, 40, 0x7e8582, 0, 9, -52); // north podium
      p.frustum(66, 52, 66, 52, 68, glass2, 0, 0, 0); // tapered base
      for (let i = 0; i < 8; i++) {
        const y = 68 + i * 42.5;
        p.frustum(46, 54, 46, 54, 41, i % 2 ? glass2 : glass, 0, y, 0);
        p.box(55.5, 1.8, 55.5, band, 0, y + 41.4, 0); // segment joint ring
      }
      p.frustum(44, 26, 44, 26, 44, glass, 0, 408, 0); // crown
      p.cyl(0.5, 1.8, 56, 8, 0x9fb4ac, 0, 480, 0); // spire to 508 m
      p.sphere(3.2, band, 0, 452, 0);
    },
  },
  {
    // Chiang Kai-shek Memorial Hall — white hall, blue octagonal roof.
    name: '中正紀念堂', lat: 25.034811, lon: 121.521519, suppressR: 95,
    collide: { hx: 47, hz: 47 },
    build: (p) => {
      const white = 0xf2efe8, stone = 0xd8d2c4, blue = 0x2b4f9e;
      p.box(96, 5, 96, stone, 0, 2.5, 0);
      p.box(82, 6, 82, stone, 0, 8, 0);
      p.box(62, 30, 62, white, 0, 26, 0);
      p.box(66, 3, 66, 0xe2ddd0, 0, 42.5, 0); // cornice
      p.cone(47, 34, 8, blue, 0, 61, 0, Math.PI / 8); // octagonal pyramid roof
      p.cyl(1.2, 2.2, 6, 8, 0xd9a441, 0, 80, 0);
      p.sphere(2.4, 0xd9a441, 0, 84, 0);
      // South stairs.
      for (let i = 0; i < 4; i++) p.box(34, 1.6, 4, stone, 0, 9.5 - i * 2.2, 43 + i * 3.6);
      // Arched doorway hint (dark inset) on the south face.
      p.box(12, 18, 1.5, 0x4a4238, 0, 20, 31.2);
    },
  },
  {
    // Taipei Main Station — wide block, big green hip roof, colonnade.
    name: '台北車站', lat: 25.047652, lon: 121.517046, rotY: -0.13, suppressR: 105,
    collide: { hx: 80, hz: 60 },
    build: (p) => {
      const wall = 0xe6ddc8, roof = 0x3f6f60;
      p.box(154, 20, 110, wall, 0, 10, 0);
      p.box(158, 2.5, 114, 0xd5c9ae, 0, 21, 0);
      p.hipRoof(166, 124, 20, 96, roof, 0, 22, 0);
      p.box(60, 4, 10, roof, 0, 43, 0); // ridge cap block
      for (let i = 0; i < 13; i++) {
        p.cyl(1.1, 1.1, 17, 8, 0xf0e8d4, -72 + i * 12, 8.5, 59);
      }
      p.box(152, 3, 7, 0xd5c9ae, 0, 18.5, 59); // entablature
      p.box(30, 12, 2, 0x5a6a72, 0, 8, 55.5); // entrance glass
    },
  },
  {
    // Grand Hotel — red palace on a green hill, tiered orange-tile roofs.
    name: '圓山大飯店', lat: 25.078564, lon: 121.526226, rotY: 0.06, suppressR: 88,
    collide: { hx: 60, hz: 24 },
    build: (p) => {
      const red = 0xa83c26, tile = 0xd07a24, trim = 0xf0e6d2;
      p.add(new THREE.ConeGeometry(155, 38, 24), 0x4a6b45, mat(0, 19, 0, 0, 0, 0, 1, 1, 0.78));
      const base = 34;
      p.box(112, 30, 36, red, 0, base + 15, 0);
      for (const y of [base + 8, base + 16, base + 24]) p.box(113, 1.4, 37, trim, 0, y, 0);
      p.chineseRoof(126, 50, 13, tile, 0, base + 30, 0);
      p.box(84, 11, 30, red, 0, base + 48, 0);
      p.chineseRoof(96, 42, 11, tile, 0, base + 53.5, 0);
      p.box(52, 9, 24, red, 0, base + 68, 0);
      p.chineseRoof(64, 34, 10, tile, 0, base + 72.5, 0);
      for (const sx of [-1, 1]) {
        p.box(36, 18, 30, red, sx * 74, base + 9, 2);
        p.chineseRoof(44, 38, 9, tile, sx * 74, base + 18, 2);
      }
    },
  },
  {
    // Taipei Performing Arts Center — silver cube, sphere through west face.
    name: '台北表演藝術中心', lat: 25.085199, lon: 121.524348, rotY: -0.25, suppressR: 78,
    collide: { hx: 34, hz: 34 },
    build: (p) => {
      p.box(80, 6, 80, 0x9aa0a6, 0, 3, 0);
      p.box(58, 54, 58, 0xb8bdc2, 0, 33, 0);
      for (let i = 0; i < 4; i++) p.box(58.6, 1, 58.6, 0x9aa0a6, 0, 14 + i * 13, 0);
      p.sphere(23, 0xc9ced2, -30, 34, 0, 1, 1, 1, 28, 20);
      p.box(20, 10, 2, 0x46525c, 8, 11, 29.5); // entrance glass (south)
    },
  },
  {
    // Taipei Arena — silver dome on a round base.
    name: '台北小巨蛋', lat: 25.050740, lon: 121.549989, suppressR: 92,
    collide: { hx: 58, hz: 58 },
    build: (p) => {
      p.cyl(64, 66, 16, 28, 0x8f979e, 0, 8, 0);
      p.sphere(60, 0xaebfc9, 0, 16, 0, 1, 0.42, 1, 32, 18);
      p.cyl(19, 21, 4, 20, 0x93a5b0, 0, 40, 0);
      p.torus(61, 1, 0x7e8b94, 0, 17, 0, 0, Math.PI / 2);
    },
  },
  {
    // Taipei Dome — larger elliptical ribbed shell.
    name: '台北大巨蛋', lat: 25.042420, lon: 121.559404, rotY: -0.1, suppressR: 128,
    collide: { hx: 102, hz: 78 },
    build: (p) => {
      p.add(new THREE.CylinderGeometry(80, 82, 15, 32), 0x9a958a, mat(0, 7.5, 0, 0, 0, 0, 1.28, 1, 1));
      p.sphere(82, 0xd6cfc0, 0, 15, 0, 1.28, 0.42, 1, 36, 20);
      for (const [r, y] of [[78, 24], [66, 34], [48, 42]] as const) {
        p.add(new THREE.TorusGeometry(r, 0.9, 6, 44), 0xb8ae9c, mat(0, y, 0, 0, Math.PI / 2, 0, 1.28, 1, 1));
      }
      p.add(new THREE.CylinderGeometry(24, 26, 4, 24), 0xc4bba6, mat(0, 48, 0, 0, 0, 0, 1.28, 1, 1));
    },
  },
  {
    // Presidential Office Building — red brick, white bands, central tower.
    name: '總統府', lat: 25.040000, lon: 121.511973, suppressR: 92,
    collide: { hx: 71, hz: 41 },
    build: (p) => {
      const brick = 0x9c4a36, band = 0xe8e0d0, roof = 0x4a4a52;
      p.box(138, 26, 78, brick, 0, 13, 0);
      for (const y of [7, 14, 21, 26.5]) p.box(139, 1.6, 79, band, 0, y, 0);
      p.hipRoof(142, 82, 8, 104, roof, 0, 27, 0);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          p.box(17, 32, 17, brick, sx * 62, 16, sz * 32);
          p.cone(14, 10, 4, roof, sx * 62, 37, sz * 32, Math.PI / 4);
        }
      }
      p.box(21, 56, 21, brick, 0, 28, 0); // central tower
      for (const y of [20, 36, 52]) p.box(22, 1.8, 22, band, 0, y, 0);
      p.cone(17, 15, 4, roof, 0, 63.5, 0, Math.PI / 4);
      p.cyl(0.4, 1.1, 9, 6, 0xd9d9d9, 0, 75, 0);
    },
  },
  {
    // Ximending Red House — red octagon, conical roof, cross annex.
    name: '西門紅樓', lat: 25.042099, lon: 121.506496, suppressR: 40,
    collide: { hx: 19, hz: 19 },
    build: (p) => {
      const brick = 0xa04030;
      p.cyl(17, 17.5, 13, 8, brick, 0, 6.5, 0, Math.PI / 8);
      p.cyl(18.6, 18.6, 1.4, 8, 0xe8e0d0, 0, 13.4, 0, Math.PI / 8);
      p.cone(20.5, 11, 8, 0x6e3a30, 0, 19.5, 0, Math.PI / 8);
      p.sphere(1.8, 0xd9a441, 0, 26, 0);
      p.box(15, 9, 40, brick, 0, 4.5, -34); // annex to the north
      p.hipRoof(19, 44, 5, 30, 0x6e3a30, 0, 9, -34, Math.PI / 2);
    },
  },
  {
    // Longshan Temple — layered curved roofs, ornate colors.
    name: '龍山寺', lat: 25.037263, lon: 121.499865, suppressR: 50,
    collide: { hx: 26, hz: 18 },
    build: (p) => {
      const roof = 0xb5502f, wall = 0x8a4a3a, gold = 0xd9a441;
      p.box(58, 2, 44, 0x9a938a, 0, 1, 0);
      p.box(42, 11, 22, wall, 0, 7.5, -4);
      p.chineseRoof(52, 31, 7.5, roof, 0, 13, -4);
      p.chineseRoof(38, 24, 7, roof, 0, 19.5, -4);
      p.box(6, 2.4, 2, gold, 0, 27.5, -4);
      for (const sx of [-1, 1]) {
        p.box(13, 8, 30, wall, sx * 30, 6, 0);
        p.chineseRoof(17, 34, 5.5, roof, sx * 30, 10, 0, Math.PI / 2);
      }
      // Front gate (south).
      for (const sx of [-1, 1]) p.cyl(1, 1, 9, 8, 0xa83c26, sx * 9, 6.5, 22);
      p.chineseRoof(30, 11, 5.5, roof, 0, 11, 22);
    },
  },
  {
    // Sun Yat-sen Memorial Hall — wide curved yellow-tile roof.
    name: '國父紀念館', lat: 25.039998, lon: 121.560308, suppressR: 82,
    collide: { hx: 51, hz: 51 },
    build: (p) => {
      p.box(104, 3, 104, 0xcabfa4, 0, 1.5, 0);
      p.box(96, 18, 96, 0xe3d9c2, 0, 12, 0);
      for (let i = 0; i < 9; i++) {
        p.cyl(1.3, 1.3, 18, 8, 0xd8cbb0, -44 + i * 11, 12, 49);
      }
      p.chineseRoof(118, 118, 24, 0xd9a441, 0, 21, 0);
      p.box(10, 3, 4, 0xb5832e, 0, 47, 0);
    },
  },
  {
    // Miramar Ferris wheel on the mall roof (mall massing stays).
    name: '美麗華摩天輪', lat: 25.08385, lon: 121.55795,
    build: (p) => {
      p.box(26, 8, 20, 0x9aa0a6, 0, 27, 0); // roof base block
      for (const sx of [-1, 1]) {
        p.strut(sx * 17, 26, 0, 0, 66, 0, 1.6, 0xd8dde0);
        p.strut(sx * 17, 26, 7, 0, 66, 0, 1.1, 0xc4cace);
        p.strut(sx * 17, 26, -7, 0, 66, 0, 1.1, 0xc4cace);
      }
    },
    rotor: {
      x: 0, y: 66, z: 0, speed: 0.06,
      build: (p) => {
        const R = 34;
        p.torus(R, 0.9, 0xe8ecee);
        p.torus(R * 0.62, 0.5, 0xd8dde0);
        p.cyl(2.6, 2.6, 4, 12, 0xc23b2a, 0, 0, 0, 0, Math.PI / 2);
        const gondolaColors = [0xc23b2a, 0xd9a441, 0x3d7a68, 0x2b4f9e, 0xe8e0d0, 0xb5502f];
        for (let i = 0; i < 16; i++) {
          const a = (i / 16) * Math.PI * 2;
          const x = Math.cos(a) * R, y = Math.sin(a) * R;
          p.strut(0, 0, 0, x, y, 0, 0.35, 0xd8dde0);
          p.box(3.6, 3.2, 3.2, gondolaColors[i % gondolaColors.length], x, y - 2.6, 0);
        }
      },
    },
  },
  {
    // Tao Zhu Yin Yuan — twisted double-helix towers with planted balconies.
    name: '陶朱隱園', lat: 25.038534, lon: 121.570378, suppressR: 56,
    collide: { hx: 36, hz: 22 },
    build: (p) => {
      p.box(78, 6, 44, 0x8f979e, 0, 3, 0);
      const layers = 20, lh = 4.65;
      for (const [ox, phase] of [[-17, 0], [17, Math.PI / 2]] as const) {
        for (let i = 0; i < layers; i++) {
          const t = i / (layers - 1);
          const ry = phase + t * (Math.PI / 2);
          const y = 6 + i * lh;
          p.box(25, lh, 25, i % 2 ? 0x74957f : 0x6f8f7d, ox, y + lh / 2, 0, ry);
          p.box(28.5, 0.8, 28.5, i % 3 ? 0xd8d4c8 : 0x4a7a4f, ox, y + lh, 0, ry);
        }
      }
    },
  },
  {
    // Dazhi Bridge — red tied arch over the Keelung River (deck is the road).
    name: '大直橋', lat: 25.0758, lon: 121.54435,
    build: (p) => {
      const red = 0xc23b2a, R = 135, squash = 0.34;
      for (const sx of [-1, 1]) {
        p.torus(R, 2.4, red, sx * 10, 2, 0, Math.PI / 2, 0, Math.PI, squash);
        p.box(1.4, 2.6, 302, 0x8a4a42, sx * 10.5, 1.9, 0); // deck girder
        for (let z = -126; z <= 126; z += 18) {
          const y = 2 + squash * Math.sqrt(Math.max(0, R * R - z * z));
          p.strut(sx * 10, y, z, sx * 10, 3, z, 0.32, 0xd8dde0);
        }
        p.box(6, 8, 10, 0x9a938a, sx * 10, 0, 138);
        p.box(6, 8, 10, 0x9a938a, sx * 10, 0, -138);
      }
      for (const z of [-60, -30, 0, 30, 60]) {
        const y = 2 + squash * Math.sqrt(R * R - z * z);
        p.strut(-10, y, z, 10, y, z, 0.9, red);
      }
    },
  },
  {
    // Nan Shan Plaza — stepped tapering glass tower near 101.
    name: '南山廣場', lat: 25.034392, lon: 121.567371, rotY: 0.06, suppressR: 72,
    collide: { hx: 35, hz: 27 },
    build: (p) => {
      const widths = [66, 60, 54, 47, 40, 33];
      widths.forEach((w, i) => {
        const y = i * 45.5;
        p.frustum(w, w - 4, w * 0.72, (w - 4) * 0.72, 45.5, i % 2 ? 0x86a0b2 : 0x7d94a6, 0, y, 0);
        p.box(w - 2, 1.6, (w - 2) * 0.72, 0x5d7484, 0, y + 45.5, 0);
      });
      p.box(24, 6, 18, 0x5d7484, 0, 276, 0);
    },
  },
];

// ------------------------------------------------------------- public API
export interface LandmarkModelInfo { name: string; x: number; z: number }

const resolved = DEFS.map((def) => {
  const [x, z] = project(def.lat, def.lon);
  return { def, x, z };
});

export const LANDMARK_MODELS: LandmarkModelInfo[] = resolved.map(({ def, x, z }) => ({
  name: def.name, x, z,
}));

/**
 * True if a generic extruded building should be skipped because a
 * landmark model replaces it. The h > 400 rule removes the duplicate
 * 508 m MRT-exit entry next to Taipei 101.
 */
export function isSuppressedBuilding(cx: number, cz: number, h: number): boolean {
  if (h > 400) return true;
  for (const { def, x, z } of resolved) {
    if (!def.suppressR) continue;
    const dx = cx - x, dz = cz - z;
    if (dx * dx + dz * dz < def.suppressR * def.suppressR) return true;
  }
  return false;
}

const CULL_RADIUS = 3200;

export class Landmarks {
  readonly group = new THREE.Group();
  private entries: { group: THREE.Group; x: number; z: number }[] = [];
  private rotors: { mesh: THREE.Mesh; speed: number }[] = [];

  constructor(scene: THREE.Scene) {
    for (const { def, x, z } of resolved) {
      const group = new THREE.Group();
      group.position.set(x, 0, z);
      group.rotation.y = def.rotY ?? 0;
      const parts = new Parts();
      def.build(parts);
      const mesh = new THREE.Mesh(parts.build(), landmarkMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      if (def.rotor) {
        const rp = new Parts();
        def.rotor.build(rp);
        const rotor = new THREE.Mesh(rp.build(), landmarkMaterial);
        rotor.position.set(def.rotor.x, def.rotor.y, def.rotor.z);
        rotor.castShadow = true;
        group.add(rotor);
        this.rotors.push({ mesh: rotor, speed: def.rotor.speed });
      }
      group.visible = false;
      this.group.add(group);
      this.entries.push({ group, x, z });
    }
    scene.add(this.group);
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    for (const e of this.entries) {
      const d = Math.hypot(e.x - playerPos.x, e.z - playerPos.z);
      e.group.visible = d < CULL_RADIUS;
    }
    for (const r of this.rotors) r.mesh.rotation.z += dt * r.speed;
  }

  /** Circle-vs-landmark-AABB push-out; returns true on hit. */
  collide(pos: THREE.Vector3, r: number): boolean {
    let hit = false;
    for (const { def, x, z } of resolved) {
      if (!def.collide) continue;
      const { hx, hz } = def.collide;
      if (Math.abs(pos.x - x) > hx + r || Math.abs(pos.z - z) > hz + r) continue;
      const pushLeft = pos.x - (x - hx - r);
      const pushRight = x + hx + r - pos.x;
      const pushBack = pos.z - (z - hz - r);
      const pushFwd = z + hz + r - pos.z;
      const min = Math.min(pushLeft, pushRight, pushBack, pushFwd);
      if (min === pushLeft) pos.x = x - hx - r;
      else if (min === pushRight) pos.x = x + hx + r;
      else if (min === pushBack) pos.z = z - hz - r;
      else pos.z = z + hz + r;
      hit = true;
    }
    return hit;
  }
}
