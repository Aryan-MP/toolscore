import { isClean, share } from "./scoring.js";
import { mean, signTest } from "./stats.js";
import type { ScanResult, TaskResult } from "./types.js";

export interface Comparison {
  /** Tasks that have a valid result on both sides. */
  tasks: number;
  /** Tasks that are in only one scan, or failed in one. */
  leftOut: number;
  cleanBefore: number;
  cleanAfter: number;
  callsBefore: number;
  callsAfter: number;
  better: number;
  worse: number;
  /** Chance of a split this uneven if the change did nothing. */
  p: number;
  verdict: "better" | "worse" | "no clear difference";
}

const clean = (r: TaskResult) => share(r, isClean);
const callCount = (r: TaskResult) =>
  mean(r.attempts.filter((a) => a.outcome !== "error").map((a) => a.calls.length));

/** Compares two scans task by task. Hard tasks are hard on both sides, so they cancel out. */
export function compare(before: ScanResult, after: ScanResult): Comparison {
  const later = new Map(after.results.map((r) => [r.task.id, r]));
  const pairs = before.results.flatMap((b) => {
    const a = later.get(b.task.id);
    if (!a || a.task.request !== b.task.request) return [];
    const [x, y] = [clean(b), clean(a)];
    return x === null || y === null ? [] : [{ x, y, callsX: callCount(b), callsY: callCount(a) }];
  });
  if (pairs.length === 0) {
    throw new Error("The two scans share no tasks. Run both with the same task file (--tasks).");
  }
  const better = pairs.filter((d) => d.y > d.x).length;
  const worse = pairs.filter((d) => d.y < d.x).length;
  const p = signTest(better, worse);
  return {
    tasks: pairs.length,
    leftOut: new Set([...before.results, ...after.results].map((r) => r.task.id)).size - pairs.length,
    cleanBefore: mean(pairs.map((d) => d.x)),
    cleanAfter: mean(pairs.map((d) => d.y)),
    callsBefore: mean(pairs.map((d) => d.callsX)),
    callsAfter: mean(pairs.map((d) => d.callsY)),
    better,
    worse,
    p,
    verdict: p >= 0.05 ? "no clear difference" : better > worse ? "better" : "worse",
  };
}
