// OWNER: S6. k-nearest-neighbour graph over the real LED positions, joined into one piece.

export interface Graph {
  n: number;
  pos: Float32Array;
  /** adj[i] = neighbours of i (symmetric). */
  adj: number[][];
}

const dist2 = (p: Float32Array, i: number, j: number) =>
  (p[3 * i]! - p[3 * j]!) ** 2 + (p[3 * i + 1]! - p[3 * j + 1]!) ** 2 + (p[3 * i + 2]! - p[3 * j + 2]!) ** 2;

export function buildGraph(pos: Float32Array, n: number, k = 7): Graph {
  const sets: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const near = new Int32Array(k), nearD = new Float64Array(k);
  for (let i = 0; i < n; i++) {
    nearD.fill(Infinity);
    near.fill(-1);
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const d = dist2(pos, i, j);
      if (d >= nearD[k - 1]!) continue;
      let s = k - 1;
      for (; s > 0 && nearD[s - 1]! > d; s--) { nearD[s] = nearD[s - 1]!; near[s] = near[s - 1]!; }
      nearD[s] = d; near[s] = j;
    }
    for (const j of near) if (j >= 0) { sets[i]!.add(j); sets[j]!.add(i); }
  }

  // Separate pieces (a clump hanging away from the rest): bridge each to its nearest outsider.
  for (;;) {
    const comp = components(sets);
    if (comp.length <= 1) break;
    const piece = comp.reduce((a, b) => (b.length < a.length ? b : a));
    const inside = new Set(piece);
    let bi = -1, bj = -1, best = Infinity;
    for (const i of piece) {
      for (let j = 0; j < n; j++) {
        if (inside.has(j)) continue;
        const d = dist2(pos, i, j);
        if (d < best) { best = d; bi = i; bj = j; }
      }
    }
    if (bi < 0) break; // non-finite positions: nothing sensible to bridge
    sets[bi]!.add(bj);
    sets[bj]!.add(bi);
  }
  return { n, pos, adj: sets.map((s) => [...s]) };
}

export function components(adj: ReadonlyArray<Iterable<number>>): number[][] {
  const seen = new Uint8Array(adj.length);
  const out: number[][] = [];
  for (let s = 0; s < adj.length; s++) {
    if (seen[s]) continue;
    seen[s] = 1;
    const piece = [s];
    for (let h = 0; h < piece.length; h++) {
      for (const j of adj[piece[h]!]!) if (!seen[j]) { seen[j] = 1; piece.push(j); }
    }
    out.push(piece);
  }
  return out;
}
