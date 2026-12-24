// OWNER: S6. Storm state: the build-and-calm cycle, rain, in-cloud flickers and the timing of each strike.
import { growBolt, type Bolt } from "./bolt.ts";
import { buildGraph, type Graph } from "./graph.ts";
import { makeRng, type Rng } from "./rng.ts";

export interface StormParams {
  intensity: number;
  strike_rate: number; // strikes per minute, averaged over the storm cycle
  rain: number;
  cloud_speed: number;
  branching: number;
  leader_time: number;
  cycle_time: number;
  calm: number; // how far the storm dies down between its peaks: 0 = never
  rain_speed: number;
  sheet: number; // how often clouds flicker without a strike
  restrikes: number; // multiplier on the extra strokes after the first
  afterglow: number; // how long a bolt takes to fade, multiplier
}

export const MAX_DROPS = 96;
export const MAX_FLICKERS = 3;
const HOLD = 0.04; // s a stroke stays at full strength, so that at least one output frame catches it

export class StormSim {
  readonly graph: Graph;
  private rand: Rng;
  t = 0;
  /** 0 calm .. 1 full storm. */
  activity = 0.5;
  private cyclePhase = 0.25;
  private charge = 0;
  private threshold = 1;
  private firstAt: number;
  struck = 0;

  // cloud drift, integrated so speed changes don't jump
  drift = 0;

  // rain drops: angle around the tree, head height, speed, brightness
  readonly dropAz = new Float32Array(MAX_DROPS);
  readonly dropZ = new Float32Array(MAX_DROPS);
  readonly dropSpeed = new Float32Array(MAX_DROPS);
  readonly dropLevel = new Float32Array(MAX_DROPS);

  // in-cloud flickers
  readonly flickerPos = new Float32Array(MAX_FLICKERS * 3);
  readonly flickerRadius = new Float32Array(MAX_FLICKERS);
  readonly flickerLevel = new Float32Array(MAX_FLICKERS);
  private flickerPulses = new Int32Array(MAX_FLICKERS);
  private flickerNext = new Float32Array(MAX_FLICKERS);
  private flickerAmp = new Float32Array(MAX_FLICKERS);

  // the current strike
  bolt: Bolt | null = null;
  /** Seconds since the leader started. */
  boltAge = 0;
  leaderTime = 0.45;
  /** Stepped leader progress 0..1. */
  front = 0;
  /** Strength of the running return stroke / re-strike. */
  flash = 0;
  /** Seconds since the latest stroke, -1 while the leader is still coming down. */
  sinceStroke = -1;
  private jumps: { at: number; to: number }[] = [];
  private strokes: { gap: number; amp: number }[] = [];
  private strokeIndex = 0;
  private strokeAmp = 0;

  private flashTimes = [-9, -9, -9];
  private zMin = 0;
  private zMax = 1;

  constructor(pos: Float32Array, count: number, seed: number) {
    this.graph = buildGraph(pos, count);
    this.rand = makeRng(seed);
    this.zMin = Infinity; this.zMax = -Infinity;
    for (let i = 0; i < count; i++) { this.zMin = Math.min(this.zMin, pos[3 * i + 2]!); this.zMax = Math.max(this.zMax, pos[3 * i + 2]!); }
    this.firstAt = 3 + this.rand() * 3;
    for (let d = 0; d < MAX_DROPS; d++) { this.newDrop(d); this.dropZ[d] = this.zMin + this.rand() * (this.zMax - this.zMin); }
  }

  private newDrop(d: number) {
    this.dropAz[d] = (this.rand() * 2 - 1) * Math.PI; // same range as atan2
    this.dropZ[d] = this.zMax + this.rand() * 0.6;
    this.dropSpeed[d] = 1.3 + this.rand() * 1.1;
    this.dropLevel[d] = 0.4 + this.rand() * 0.6;
  }

  /** Comfort limit: true (and recorded) only if this would not be a fourth flash within one second. */
  private takeFlash(): boolean {
    if (this.t - this.flashTimes[0]! < 1.02) return false;
    this.flashTimes.shift();
    this.flashTimes.push(this.t);
    return true;
  }

  step(dt: number, p: StormParams) {
    this.t += dt;
    this.cyclePhase = (this.cyclePhase + dt / Math.max(10, p.cycle_time)) % 1;
    // two slower wobbles so that no two cycles are alike
    const wobble = 0.1 * Math.sin(this.t * 0.173) + 0.07 * Math.sin(this.t * 0.0611 + 2);
    const full = Math.max(0, Math.min(1, 0.5 - 0.5 * Math.cos(2 * Math.PI * this.cyclePhase) + wobble));
    this.activity = 1 - p.calm * (1 - full);
    this.drift += dt * p.cloud_speed * (0.5 + 0.5 * p.intensity) * (0.6 + 0.8 * this.activity);

    for (let d = 0; d < MAX_DROPS; d++) {
      this.dropZ[d]! -= dt * this.dropSpeed[d]! * p.rain_speed;
      if (this.dropZ[d]! < this.zMin - 0.35) this.newDrop(d);
    }

    this.stepFlickers(dt, p);
    this.stepBolt(dt, p.afterglow);

    if (p.strike_rate < 0.05) return; // a slider on its way to 0 only gets there asymptotically
    this.charge += dt * (p.strike_rate / 60) * (0.35 + 1.9 * this.activity ** 2);
    const first = this.struck === 0 && this.t >= this.firstAt;
    if (!this.bolt && (first || this.charge >= this.threshold)) this.strike(p);
    this.charge = Math.min(this.charge, 2);
  }

  private stepFlickers(dt: number, p: StormParams) {
    const rate = p.sheet * p.intensity * (0.08 + 0.25 * this.activity);
    for (let f = 0; f < MAX_FLICKERS; f++) {
      this.flickerLevel[f]! *= Math.exp(-dt / 0.09);
      if (this.flickerPulses[f]! > 0) {
        this.flickerNext[f]! -= dt;
        if (this.flickerNext[f]! <= 0) {
          this.flickerPulses[f]!--;
          this.flickerNext[f] = 0.08 + this.rand() * 0.3;
          if (this.takeFlash()) this.flickerLevel[f] = this.flickerAmp[f]! * (0.5 + 0.5 * this.rand());
        }
      } else if (this.flickerLevel[f]! < 0.02 && !this.bolt && this.rand() < (rate * dt) / MAX_FLICKERS) {
        const { pos, n } = this.graph;
        // somewhere in the upper half
        let i = Math.floor(this.rand() * n);
        for (let tries = 0; tries < 20 && pos[3 * i + 2]! < (this.zMin + this.zMax) / 2; tries++) i = Math.floor(this.rand() * n);
        for (let c = 0; c < 3; c++) this.flickerPos[3 * f + c] = pos[3 * i + c]!;
        this.flickerRadius[f] = 0.35 + this.rand() * 0.3;
        this.flickerAmp[f] = 0.6 + this.rand() * 0.6;
        this.flickerPulses[f] = 2 + Math.floor(this.rand() * 3);
        this.flickerNext[f] = 0;
      }
    }
  }

  /** Start a new bolt (leader first). */
  strike(p: StormParams) {
    const r = this.rand;
    this.bolt = growBolt(this.graph, r, p.branching);
    this.struck++;
    this.charge = 0;
    this.threshold = 0.4 + r() * 1.2;
    this.boltAge = 0;
    this.front = 0;
    this.flash = 0;
    this.sinceStroke = -1;
    this.leaderTime = p.leader_time * (0.75 + 0.5 * r());
    // the leader creeps in uneven jumps
    const count = 7 + Math.floor(r() * 5);
    this.jumps = [];
    let at = 0, to = 0;
    for (let k = 0; k < count; k++) {
      this.jumps.push({ at: (at += 0.3 + r()), to: (to += 0.4 + r()) });
    }
    for (const j of this.jumps) { j.at = ((j.at - this.jumps[0]!.at) / at) * this.leaderTime; }
    for (const j of this.jumps) j.to /= to;
    const re = Math.round((1 + Math.floor(r() * 4)) * p.restrikes);
    this.strokes = [{ gap: 0, amp: 1 }];
    for (let k = 0; k < re; k++) this.strokes.push({ gap: 0.09 + r() ** 2 * 0.35, amp: 0.4 + r() * 0.5 });
    this.strokeIndex = 0;
    this.strokeAmp = 0;
  }

  private stepBolt(dt: number, afterglow: number) {
    if (!this.bolt) return;
    this.boltAge += dt;
    for (const j of this.jumps) if (this.boltAge >= j.at) this.front = Math.max(this.front, j.to);
    // a long afterglow must not hold up the next strike: once that is due, the rest of it goes by faster
    const hurry = this.sinceStroke > 2.4 && this.charge >= this.threshold ? 6 : 1;
    if (this.sinceStroke >= 0) this.sinceStroke += dt * hurry;

    const next = this.strokes[this.strokeIndex];
    if (next) {
      const due = this.strokeIndex === 0 ? this.boltAge >= this.leaderTime : this.sinceStroke >= next.gap;
      if (due && this.takeFlash()) {
        this.strokeIndex++;
        this.strokeAmp = next.amp;
        this.sinceStroke = 0;
        this.front = 1;
      }
    } else if (this.sinceStroke > 2.4 * afterglow) {
      this.bolt = null;
      this.flash = 0;
      this.sinceStroke = -1;
      return;
    }
    this.flash = this.sinceStroke < 0 ? 0 : this.strokeAmp * Math.exp(-Math.max(0, this.sinceStroke - HOLD) / 0.05);
  }
}
