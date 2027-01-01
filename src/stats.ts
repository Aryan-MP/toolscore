import type { Rate } from "./types.js";

/**
 * Wilson 95% interval for a share of `n` tasks. `n` counts tasks, not attempts:
 * ten attempts at one task say a lot about that task and little about the next.
 * With repeats this makes the interval a bit wider than it has to be, never too narrow.
 */
export function wilson(rate: number, n: number): Rate {
  if (n === 0) return { rate: 0, low: 0, high: 1, n };
  const z2 = 1.96 ** 2;
  const middle = (rate + z2 / (2 * n)) / (1 + z2 / n);
  const half = (1.96 / (1 + z2 / n)) * Math.sqrt((rate * (1 - rate)) / n + z2 / (4 * n * n));
  return { rate, low: Math.max(0, middle - half), high: Math.min(1, middle + half), n };
}

/**
 * Exact two-sided sign test: if a change did nothing, how often would a split
 * between better and worse at least this uneven come up by luck?
 */
export function signTest(better: number, worse: number): number {
  const n = better + worse;
  if (n === 0) return 1;
  let term = 0.5 ** n;
  let tail = term;
  for (let k = 1; k <= Math.min(better, worse); k++) {
    term *= (n - k + 1) / k;
    tail += term;
  }
  return Math.min(1, 2 * tail);
}

export function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}
