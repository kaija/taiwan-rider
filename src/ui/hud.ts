import * as THREE from 'three';
import { WORLD_HALF, PITCH, ROAD_W, roadLines } from '../config';
import type { CityData } from '../world/city';

/** DOM HUD: speedometer + canvas minimap (north-up). */
export class Hud {
  private speedEl: HTMLElement;
  private mapCtx: CanvasRenderingContext2D;
  private mapSize: number;
  private city: CityData;
  private lastSpeedShown = -1;

  constructor(city: CityData) {
    this.city = city;
    this.speedEl = document.getElementById('speed-value')!;
    const canvas = document.getElementById('minimap') as HTMLCanvasElement;
    this.mapCtx = canvas.getContext('2d')!;
    this.mapSize = canvas.width;
  }

  update(speedKmh: number, playerPos: THREE.Vector3, heading: number): void {
    const shown = Math.round(speedKmh);
    if (shown !== this.lastSpeedShown) {
      this.speedEl.textContent = String(shown);
      this.lastSpeedShown = shown;
    }
    this.drawMinimap(playerPos, heading);
  }

  private drawMinimap(playerPos: THREE.Vector3, heading: number): void {
    const g = this.mapCtx;
    const size = this.mapSize;
    const scale = size / (WORLD_HALF * 2 + 30);
    const toMap = (x: number, z: number): [number, number] => [
      size / 2 + x * scale,
      size / 2 + z * scale, // -z is north = up
    ];

    g.fillStyle = '#1d2731';
    g.fillRect(0, 0, size, size);

    // Blocks.
    g.fillStyle = '#33414f';
    for (const b of this.city.blocks) {
      const [x, y] = toMap(b.x - b.w / 2, b.z - b.d / 2);
      g.fillRect(x, y, b.w * scale, b.d * scale);
    }

    // Roads.
    g.strokeStyle = '#7d8b99';
    g.lineWidth = Math.max(2, ROAD_W * scale * 0.55);
    for (const line of roadLines()) {
      const [x1, y1] = toMap(line, -WORLD_HALF);
      const [x2, y2] = toMap(line, WORLD_HALF);
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
      const [x3, y3] = toMap(-WORLD_HALF, line);
      const [x4, y4] = toMap(WORLD_HALF, line);
      g.beginPath();
      g.moveTo(x3, y3);
      g.lineTo(x4, y4);
      g.stroke();
    }
    void PITCH;

    // Landmark.
    const [lx, ly] = toMap(this.city.landmark.x, this.city.landmark.z);
    g.fillStyle = '#ffd166';
    g.beginPath();
    g.arc(lx, ly, 7, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#1d2731';
    g.font = 'bold 11px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('101', lx, ly + 0.5);

    // Player arrow. Heading 0 = +z (south/down on map), PI = north/up.
    const [px, py] = toMap(playerPos.x, playerPos.z);
    g.save();
    g.translate(px, py);
    g.rotate(Math.PI - heading);
    g.fillStyle = '#ff4757';
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, -11);
    g.lineTo(7, 8);
    g.lineTo(0, 4);
    g.lineTo(-7, 8);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();

    // North label.
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.font = 'bold 13px sans-serif';
    g.textAlign = 'center';
    g.fillText('N', size / 2, 12);
  }
}
