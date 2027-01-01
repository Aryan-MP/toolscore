import { mean, wilson } from "./stats.js";
import type { Attempt, Outcome, Pair, ScanResult, TaskResult } from "./types.js";

export const isClean = (a: Attempt): boolean => a.outcome === "exact" || a.outcome === "careful";

/** Share of a task's valid attempts that satisfy `test`, or null when none was valid. */
export function share(result: TaskResult, test: (a: Attempt) => boolean): number | null {
  const valid = result.attempts.filter((a) => a.outcome !== "error");
  return valid.length === 0 ? null : valid.filter(test).length / valid.length;
}

function countPairs(results: TaskResult[], outcome: Outcome): Pair[] {
  const pairs = new Map<string, Pair>();
  for (const { task, attempts } of results) {
    for (const attempt of attempts) {
      if (attempt.outcome !== outcome) continue;
      const names = attempt.calls.map((c) => c.name);
      names.splice(names.indexOf(task.expectedTool), outcome === "extra" ? 1 : 0); // the one call it needed
      for (const called of new Set(names)) {
        const key = JSON.stringify([task.expectedTool, called]);
        const pair = pairs.get(key) ?? { expected: task.expectedTool, called, count: 0 };
        pair.count++;
        pairs.set(key, pair);
      }
    }
  }
  return [...pairs.values()].sort((a, b) => b.count - a.count);
}

export type ScanMeta = Pick<
  ScanResult,
  "server" | "provider" | "model" | "generator" | "toolsetHash" | "toolCount" | "runs"
>;

export function scoreResults(results: TaskResult[], meta: ScanMeta): ScanResult {
  const outcomes: Record<Outcome, number> = { exact: 0, careful: 0, extra: 0, unfinished: 0, wrong: 0, none: 0, error: 0 };
  for (const r of results) for (const a of r.attempts) outcomes[a.outcome]++;

  /** Every task weighs the same, however many of its attempts were valid. */
  const rate = (test: (a: Attempt) => boolean) => {
    const shares = results.map((r) => share(r, test)).filter((s) => s !== null);
    return wilson(mean(shares), shares.length);
  };
  const checked = results
    .map((r) => r.attempts.filter((a) => a.argsCorrect !== null))
    .filter((attempts) => attempts.length > 0)
    .map((attempts) => attempts.filter((a) => a.argsCorrect).length / attempts.length);
  const calls = results
    .map((r) => r.attempts.filter((a) => a.outcome !== "error").map((a) => a.calls.length))
    .filter((counts) => counts.length > 0)
    .map(mean);

  return {
    version: 2,
    ...meta,
    taskCount: results.length,
    outcomes,
    clean: rate(isClean),
    found: rate((a) => isClean(a) || a.outcome === "extra"),
    args: wilson(mean(checked), checked.length),
    callsPerTask: mean(calls),
    overlaps: countPairs(results, "extra"),
    mixups: countPairs(results, "wrong"),
    results,
  };
}

/** True when so many attempts hit a provider error that the scan says little about the tools. */
export function isUnreliable(scan: ScanResult): boolean {
  const total = Object.values(scan.outcomes).reduce((a, b) => a + b, 0);
  return total === 0 || scan.outcomes.error / total >= 0.15;
}
