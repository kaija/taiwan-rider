import * as THREE from 'three';
import type { TileManager } from '../world/tiles';
import { LANDMARK_MODELS } from '../world/landmarks';

/**
 * DOM HUD: speedometer, current street name, and a north-up canvas
 * minimap drawn from the real road network around the player
 * (© OpenStreetMap contributors).
 */
const MAP_RADIUS = 850; // meters shown from center to edge
const ROAD_STYLE: { color: string; width: number }[] = [
  { color: '#e8a33d', width: 5 }, // motorway
  { color: '#e8a33d', width: 5 }, // trunk
  { color: '#d9dee3', width: 4 }, // primary
  { color: '#b9c2cb', width: 3 }, // secondary
  { color: '#93a1ad', width: 2.2 }, // tertiary
  { color: '#6d7a86', width: 1.6 }, // unclassified
  { color: '#59646f', width: 1.3 }, // residential
  { color: '#4a545e', width: 1.1 }, // living street
  { color: '#c98f3a', width: 2.5 }, // link
  { color: '#8a929c', width: 6 }, // runway
];

export class Hud {
  private speedEl: HTMLElement;
  private streetEl: HTMLElement;
  private mapCtx: CanvasRenderingContext2D;
  private mapSize: number;
  private lastSpeedShown = -1;
  private lastStreet = '';
  private mapTimer = 0;
  private streetTimer = 0;

  constructor(private tiles: TileManager) {
    this.speedEl = document.getElementById('speed-value')!;
    this.streetEl = document.getElementById('street')!;
    const canvas = document.getElementById('minimap') as HTMLCanvasElement;
    this.mapCtx = canvas.getContext('2d')!;
    this.mapSize = canvas.width;
  }

  update(dt: number, speedKmh: number, playerPos: THREE.Vector3, heading: number): void {
    const shown = Math.round(speedKmh);
    if (shown !== this.lastSpeedShown) {
      this.speedEl.textContent = String(shown);
      this.lastSpeedShown = shown;
    }
    this.mapTimer -= dt;
    if (this.mapTimer <= 0) {
      this.mapTimer = 1 / 12;
      this.drawMinimap(playerPos, heading);
    }
    this.streetTimer -= dt;
    if (this.streetTimer <= 0) {
      this.streetTimer = 0.5;
      const name = this.tiles.nearestRoadName(playerPos.x, playerPos.z) ?? '';
      if (name !== this.lastStreet) {
        this.lastStreet = name;
        this.streetEl.textContent = name;
      }
    }
  }

  private drawMinimap(playerPos: THREE.Vector3, heading: number): void {
    const g = this.mapCtx;
    const size = this.mapSize;
    const scale = size / 2 / MAP_RADIUS;
    const toX = (x: number) => size / 2 + (x - playerPos.x) * scale;
    const toY = (z: number) => size / 2 + (z - playerPos.z) * scale; // -z north = up

    g.fillStyle = '#232d26';
    g.fillRect(0, 0, size, size);

    const tiles = this.tiles.tilesNear(playerPos.x, playerPos.z, MAP_RADIUS + 500);

    // Green areas, then water.
    g.fillStyle = '#33513a';
    for (const tile of tiles) {
      for (const poly of tile.green) this.fillPoly(g, poly, toX, toY);
    }
    g.fillStyle = '#2b5a7a';
    for (const tile of tiles) {
      for (const poly of tile.water) this.fillPoly(g, poly, toX, toY);
      g.strokeStyle = '#2b5a7a';
      for (const line of tile.waterLines) {
        g.lineWidth = Math.max(1.5, line.width * scale);
        this.strokeLine(g, line.pts, toX, toY);
      }
    }

    // Roads, minor first so major roads draw on top.
    for (let cls = 9; cls >= 0; cls--) {
      const style = ROAD_STYLE[cls];
      g.strokeStyle = style.color;
      g.lineWidth = style.width;
      g.lineCap = 'round';
      g.beginPath();
      let any = false;
      for (const tile of tiles) {
        for (const road of tile.roads) {
          if (road.cls !== cls) continue;
          for (let i = 0; i + 1 < road.pts.length; i += 2) {
            const x = toX(road.pts[i]);
            const y = toY(road.pts[i + 1]);
            if (i === 0) g.moveTo(x, y);
            else g.lineTo(x, y);
            any = true;
          }
        }
      }
      if (any) g.stroke();
    }

    // Modeled landmarks: star + name label.
    for (const lm of LANDMARK_MODELS) {
      const x = toX(lm.x);
      const y = toY(lm.z);
      if (x < 8 || x > size - 8 || y < 8 || y > size - 8) continue;
      g.fillStyle = '#ffd166';
      g.beginPath();
      g.arc(x, y, 9, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#1d2731';
      g.font = 'bold 10px sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(/101/.test(lm.name) ? '101' : '★', x, y + 0.5);
      g.font = 'bold 11px sans-serif';
      g.fillStyle = 'rgba(255,255,255,0.92)';
      g.fillText(lm.name, x, y - 16);
    }
    // Other tall-building markers from the manifest (skip duplicates of
    // modeled landmarks and MRT-exit entries).
    for (const lm of this.tiles.landmarks) {
      if (/MRT Exit/.test(lm.name)) continue;
      if (LANDMARK_MODELS.some((m) => Math.hypot(m.x - lm.x, m.z - lm.z) < 160)) continue;
      const x = toX(lm.x);
      const y = toY(lm.z);
      if (x < 8 || x > size - 8 || y < 8 || y > size - 8) continue;
      g.fillStyle = 'rgba(255,209,102,0.75)';
      g.beginPath();
      g.arc(x, y, 5, 0, Math.PI * 2);
      g.fill();
    }

    // Player arrow. Heading 0 = +z (south/down), PI = north/up.
    g.save();
    g.translate(size / 2, size / 2);
    g.rotate(Math.PI - heading);
    g.fillStyle = '#ff4757';
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, -12);
    g.lineTo(8, 9);
    g.lineTo(0, 4);
    g.lineTo(-8, 9);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();

    // North label + scale hint.
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.font = 'bold 14px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.fillText('N', size / 2, 18);
  }

  private fillPoly(
    g: CanvasRenderingContext2D,
    pts: number[],
    toX: (x: number) => number,
    toY: (z: number) => number,
  ): void {
    g.beginPath();
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const x = toX(pts[i]);
      const y = toY(pts[i + 1]);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
    g.fill();
  }

  private strokeLine(
    g: CanvasRenderingContext2D,
    pts: number[],
    toX: (x: number) => number,
    toY: (z: number) => number,
  ): void {
    g.beginPath();
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const x = toX(pts[i]);
      const y = toY(pts[i + 1]);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }
}
