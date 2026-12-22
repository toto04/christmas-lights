// `?synth`: a pretend phone. Stands at a new spot around the tree for every capture and shakes while filming.
import type { GrayImage } from "@xmas/engine/calibration/decode.ts";
import { calFrameMask, type CalFrame } from "@xmas/engine/calibration/patterns.ts";
import { seededRandom } from "@xmas/engine/calibration/solve-math.ts";
import type { Coords, Vec3 } from "@xmas/engine/types.ts";

const WIDTH = 720, HEIGHT = 1280;
const FOCAL = HEIGHT / 2 / Math.tan((65 / 2) * (Math.PI / 180));
/** Spots 45° apart, then in between, so that any number of captures keeps adding something. */
const AZIMUTHS = [0, 45, 90, 135, 180, 225, 270, 315, 22, 112, 202, 292];

export class SynthCamera {
  private rand = seededRandom(1);
  /** Image coordinates of the visible LEDs from the current spot. */
  private leds: { i: number; u: number; v: number }[] = [];
  private noise = new Float32Array(1 << 16);
  private shake = { x: 0, y: 0, roll: 0 };

  constructor(private coords: Coords, private amount = 1) {
    for (let k = 0; k < this.noise.length; k++) this.noise[k] = 2 * Math.sqrt(-2 * Math.log(this.rand() || 1e-12)) * Math.cos(2 * Math.PI * this.rand());
  }

  /** Walk to spot number `k` (the same k gives the same place). */
  goTo(k: number): void {
    const r = seededRandom(100 + k);
    const between = (a: number, b: number) => a + (b - a) * r();
    const az = ((AZIMUTHS[k % AZIMUTHS.length]! + between(-7, 7)) * Math.PI) / 180;
    const top = Math.max(...this.coords.leds.map((l) => l.z));
    const d = between(3.6, 4.2);
    const C: Vec3 = [d * Math.cos(az), d * Math.sin(az), between(0.35, 0.75) * top];
    const yaw = az + Math.PI + between(-0.04, 0.04), pitch = Math.atan2(top / 2 - C[2], d) + between(-0.04, 0.04), roll = between(-0.08, 0.08);
    const fwd = [Math.cos(yaw) * Math.cos(pitch), Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch)];
    const right0 = [Math.sin(yaw), -Math.cos(yaw), 0];
    const down0 = [Math.cos(yaw) * Math.sin(pitch), Math.sin(yaw) * Math.sin(pitch), -Math.cos(pitch)];
    const right = right0.map((v, c) => v * Math.cos(roll) + down0[c]! * Math.sin(roll));
    const down = right0.map((v, c) => -v * Math.sin(roll) + down0[c]! * Math.cos(roll));
    const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
    this.leds = [];
    for (const l of this.coords.leds) {
      const p = [l.x - C[0], l.y - C[1], l.z - C[2]];
      // The tree hides its far side.
      if (-(p[0]! * l.x + p[1]! * l.y) / (Math.hypot(l.x, l.y) || 1) - 0.35 * p[2]! < 0 || r() < 0.08) continue;
      const depth = dot(p, fwd);
      this.leds.push({ i: l.i, u: WIDTH / 2 + (FOCAL * dot(p, right)) / depth, v: HEIGHT / 2 + (FOCAL * dot(p, down)) / depth });
    }
    this.shake = { x: 0, y: 0, roll: 0 };
  }

  /** One frame of the tree showing `frame`. The hand wanders a little between frames. */
  grab(frame: CalFrame): GrayImage {
    const s = this.shake, a = this.amount;
    const step = (v: number, size: number, limit: number) => Math.max(-limit, Math.min(limit, v + (this.rand() - 0.5) * size));
    s.x = step(s.x, 7 * a, 14 * a);
    s.y = step(s.y, 7 * a, 14 * a);
    s.roll = step(s.roll, 0.006 * a, 0.014 * a);
    const cos = Math.cos(s.roll), sin = Math.sin(s.roll);

    const data = new Float32Array(WIDTH * HEIGHT);
    let k = (this.rand() * this.noise.length) | 0;
    for (let p = 0; p < data.length; p++) data[p] = 12 + this.noise[k++ & 0xffff]!;
    const mask = calFrameMask(frame, this.coords.led_count);
    for (const l of this.leds) {
      if (!mask[l.i]) continue;
      const u = cos * (l.u - WIDTH / 2) - sin * (l.v - HEIGHT / 2) + WIDTH / 2 + s.x;
      const v = sin * (l.u - WIDTH / 2) + cos * (l.v - HEIGHT / 2) + HEIGHT / 2 + s.y;
      for (let y = Math.floor(v) - 4; y <= v + 4; y++) {
        for (let x = Math.floor(u) - 4; x <= u + 4; x++) {
          if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) continue;
          const p = y * WIDTH + x;
          data[p] = Math.min(255, data[p]! + 210 * Math.exp(-((x + 0.5 - u) ** 2 + (y + 0.5 - v) ** 2) / 3));
        }
      }
    }
    return { width: WIDTH, height: HEIGHT, data };
  }
}
