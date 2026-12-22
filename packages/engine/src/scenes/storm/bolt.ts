// OWNER: S6. One lightning bolt grown over the LED graph, dielectric-breakdown style: the main channel is
// the cheapest way down through randomly "weak" air (jagged, biased downward), side branches are random
// walks that split off it and prefer to head down and away.
import type { Graph } from "./graph.ts";
import type { Rng } from "./rng.ts";

export interface Bolt {
  /** Main channel, top to bottom. */
  main: number[];
  /** Side branches; each starts at the node it splits from (on the main channel or another branch). */
  branches: number[][];
  /** Per LED: 0 untouched, 1 main channel, 2 side branch, 3 right beside the main channel (its halo). */
  kind: Uint8Array;
  /** Per LED on the bolt: when the leader gets there, 0 (start) .. 1 (ground). */
  arrive: Float32Array;
  /** Per LED on the bolt: relative brightness (branches thin out towards their tips). */
  weight: Float32Array;
  /** Per LED: 0..1 how much the channel lights up the cloud / needles around it. */
  glow: Float32Array;
}

export function growBolt(g: Graph, rand: Rng, branching = 1): Bolt {
  const { n, pos, adj } = g;
  let zMin = Infinity, zMax = -Infinity, cx = 0, cy = 0;
  for (let i = 0; i < n; i++) {
    const z = pos[3 * i + 2]!;
    zMin = Math.min(zMin, z); zMax = Math.max(zMax, z);
    cx += pos[3 * i]! / n; cy += pos[3 * i + 1]! / n;
  }
  const H = Math.max(1e-6, zMax - zMin);
  const len = (i: number, j: number) => Math.hypot(pos[3 * i]! - pos[3 * j]!, pos[3 * i + 1]! - pos[3 * j + 1]!, pos[3 * i + 2]! - pos[3 * j + 2]!);

  const tops: number[] = [];
  for (let i = 0; i < n; i++) if (pos[3 * i + 2]! >= zMax - 0.12 * H) tops.push(i);
  const start = tops[Math.floor(rand() * tops.length)]!;
  // Keep the channel mostly on one side of the tree, so someone standing there sees the whole of it.
  const side = rand() * 2 * Math.PI;
  const offSide = (i: number) => {
    const x = pos[3 * i]! - cx, y = pos[3 * i + 1]! - cy;
    const r = Math.hypot(x, y);
    return r < 0.12 ? 0 : (1 - (x * Math.cos(side) + y * Math.sin(side)) / r) / 2;
  };

  // Dijkstra from the top with random edge costs, until the bottom is reached.
  const cost = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  cost[start] = 0;
  let end = start;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && cost[i]! < Infinity && (u < 0 || cost[i]! < cost[u]!)) u = i;
    if (u < 0) break;
    done[u] = 1;
    end = u;
    if (pos[3 * u + 2]! <= zMin + 0.1 * H) break;
    for (const v of adj[u]!) {
      if (done[v]) continue;
      const l = len(u, v);
      const up = Math.max(0, pos[3 * v + 2]! - pos[3 * u + 2]!);
      const resistance = 0.05 - Math.log(1 - rand()); // exponential: a few very easy edges, hence jagged
      const c = cost[u]! + (l * resistance + 3 * up) * (1 + 2.5 * offSide(v));
      if (c < cost[v]!) { cost[v] = c; prev[v] = u; }
    }
  }
  const main: number[] = [];
  for (let i = end; i >= 0; i = prev[i]!) main.push(i);
  main.reverse();

  const kind = new Uint8Array(n);
  const arrive = new Float32Array(n);
  const weight = new Float32Array(n);
  let total = 0;
  const along = [0];
  for (let k = 1; k < main.length; k++) along.push((total += len(main[k - 1]!, main[k]!)));
  total = Math.max(total, 1e-6);
  main.forEach((i, k) => { kind[i] = 1; arrive[i] = along[k]! / total; weight[i] = 1; });

  const branches: number[][] = [];
  const walk = (from: number, steps: number, strength: number): number[] => {
    const path = [from];
    let u = from;
    for (let s = 0; s < steps; s++) {
      let pick = -1, best = 0;
      for (const v of adj[u]!) {
        if (kind[v]) continue;
        // after the first hop, don't run back alongside the channel
        if (s > 0 && adj[v]!.some((w) => w !== u && kind[w] === 1)) continue;
        const l = len(u, v) || 1e-6;
        const down = (pos[3 * u + 2]! - pos[3 * v + 2]!) / l;
        const phi = Math.max(0.04, down + 0.45);
        const score = phi ** 2 * -Math.log(1 - rand()) * (1 - 0.5 * offSide(v));
        if (score > best) { best = score; pick = v; }
      }
      if (pick < 0) break;
      kind[pick] = 2;
      arrive[pick] = Math.min(1, arrive[u]! + len(u, pick) / total);
      weight[pick] = strength * (1 - (0.6 * s) / steps);
      path.push(pick);
      u = pick;
    }
    return path;
  };
  const want = Math.max(2, Math.round((5 + rand() * 4) * branching));
  for (let tries = 0; tries < want * 4 && branches.length < want; tries++) {
    const from = main[Math.floor(rand() * main.length * 0.85)]!;
    const b = walk(from, 3 + Math.floor(rand() * 9), 1);
    if (b.length < 3) { for (const i of b.slice(1)) kind[i] = 0; continue; }
    branches.push(b);
    if (rand() < 0.4 * branching) {
      const twig = walk(b[1 + Math.floor(rand() * (b.length - 1))]!, 2 + Math.floor(rand() * 4), 0.6);
      if (twig.length > 1) branches.push(twig);
    }
  }

  // 800 points are sparse: without a halo of close neighbours the channel reads as a dotted line
  for (const m of main) {
    for (const v of adj[m]!) if (!kind[v] && len(m, v) < 0.13) { kind[v] = 3; weight[v] = 1 - len(m, v) / 0.2; }
  }

  const glow = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let d = Infinity;
    for (const m of main) {
      const dd = (pos[3 * i]! - pos[3 * m]!) ** 2 + (pos[3 * i + 1]! - pos[3 * m + 1]!) ** 2 + (pos[3 * i + 2]! - pos[3 * m + 2]!) ** 2;
      if (dd < d) d = dd;
    }
    const h = (pos[3 * i + 2]! - zMin) / H;
    // the cloud deck at the top lights up more widely than the air further down
    glow[i] = Math.exp(-d / (0.06 + 0.22 * h * h)) * (0.45 + 0.55 * h);
  }
  return { main, branches, kind, arrive, weight, glow };
}
