import type { ConfusionPair, ScanResult, TaskResult } from "./types.js";

const SELECTION_WEIGHT = 0.6;
const PARAMETER_WEIGHT = 0.4;

export function grade(score: number): string {
  if (score >= 93) return "A";
  if (score >= 90) return "A-";
  if (score >= 87) return "B+";
  if (score >= 83) return "B";
  if (score >= 80) return "B-";
  if (score >= 77) return "C+";
  if (score >= 73) return "C";
  if (score >= 70) return "C-";
  if (score >= 60) return "D";
  return "F";
}

export function scoreResults(
  results: TaskResult[],
  meta: Pick<ScanResult, "server" | "provider" | "model" | "toolCount">
): ScanResult {
  const total = results.length;
  // Provider errors (timeouts, session limits) are the harness failing, not the
  // model; they must not count against the model's grade either way.
  const graded = results.filter((r) => !r.providerError);
  const selected = graded.filter((r) => r.selectionCorrect);
  const selectionAccuracy = graded.length === 0 ? 0 : selected.length / graded.length;
  // Parameter accuracy is conditional on correct selection: it isolates
  // "can the model fill the schema" from "can it find the tool". With no correct
  // selection there is nothing to measure, so it earns no points.
  const paramEligible = selected.filter((r) => Object.keys(r.task.expectedParams).length > 0);
  const parameterAccuracy =
    paramEligible.length === 0
      ? selected.length === 0 ? 0 : 1
      : paramEligible.filter((r) => r.paramsCorrect).length / paramEligible.length;

  const confusion = new Map<string, ConfusionPair>();
  let noCallCount = 0;
  let errorCount = 0;
  for (const r of results) {
    if (r.providerError) {
      errorCount++;
      continue;
    }
    if (r.selectionCorrect) continue;
    if (r.calledTool === null) {
      noCallCount++;
      continue;
    }
    const key = `${r.task.expectedTool}→${r.calledTool}`;
    const existing = confusion.get(key);
    if (existing) existing.count++;
    else confusion.set(key, { expected: r.task.expectedTool, actual: r.calledTool, count: 1 });
  }

  const score = Math.round(
    (selectionAccuracy * SELECTION_WEIGHT + parameterAccuracy * PARAMETER_WEIGHT) * 100
  );

  return {
    ...meta,
    taskCount: total,
    selectionAccuracy,
    parameterAccuracy,
    score,
    grade: grade(score),
    confusionPairs: [...confusion.values()].sort((a, b) => b.count - a.count),
    noCallCount,
    errorCount,
    results,
  };
}

/** True when so many tasks hit a provider error that the grade says little about the tools. */
export function isUnreliable(scan: ScanResult): boolean {
  return scan.errorCount / Math.max(scan.taskCount, 1) >= 0.15;
}
