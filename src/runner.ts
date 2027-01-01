import { pool } from "./pool.js";
import type { Provider, Reply } from "./providers/index.js";
import type { Attempt, Outcome, Task, TaskResult, ToolCall, ToolDef } from "./types.js";

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Ids, codes, dates, paths and addresses are right or wrong. There is no "close". */
const isLiteral = (s: string) => /[\d@/\\]/.test(s) || /^\S*[_.]\S*$/.test(s);

/**
 * Free text may be reworded: "Prisma database usage examples" is a fair search
 * for "database ORM usage examples". Six words of ten must be there. Words that
 * are literals must all be there.
 */
function textMatches(expected: string, actual: string): boolean {
  const e = expected.trim().toLowerCase();
  const a = actual.trim().toLowerCase();
  if (e === a) return true;
  // "src/app.ts" given as "/home/me/project/src/app.ts" is the same file.
  if (/^[^\s/~][^\s]*$/.test(e) && /[/.]/.test(e) && /^[/~]/.test(a) && a.endsWith(`/${e}`)) return true;
  if (!e || !a) return false;
  if (!/\s/.test(e) && isLiteral(e)) return false;
  const literals = e.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(isLiteral);
  const given = new Set(a.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")));
  if (literals.some((l) => !given.has(l))) return false;
  const wanted = new Set(words(e));
  const have = new Set(words(a));
  return wanted.size > 0 && [...wanted].filter((w) => have.has(w)).length / wanted.size >= 0.6;
}

function valuesMatch(expected: unknown, actual: unknown): boolean {
  if (typeof expected === "string" && typeof actual === "string") return textMatches(expected, actual);
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((value, i) => valuesMatch(value, actual[i]))
    );
  }
  if (typeof expected === "object" && expected !== null) {
    if (typeof actual !== "object" || actual === null) return false;
    const fields = actual as Record<string, unknown>;
    return Object.entries(expected).every(([key, value]) => valuesMatch(value, fields[key]));
  }
  return String(actual).trim().toLowerCase() === String(expected).trim().toLowerCase();
}

function mismatches(task: Task, args: Record<string, unknown>): string[] {
  return Object.entries(task.expectedParams).flatMap(([key, expected]) => {
    if (args[key] === undefined) return [`${key}: missing (expected ${JSON.stringify(expected)})`];
    if (valuesMatch(expected, args[key])) return [];
    return [`${key}: got ${JSON.stringify(args[key])}, expected ${JSON.stringify(expected)}`];
  });
}

/** True when the task needs a change, and these calls only looked around. That is good sense, not confusion. */
function onlyLooked(task: Task, calls: ToolCall[], tools: ToolDef[]): boolean {
  const readOnly = (name: string) => tools.find((t) => t.name === name)?.annotations?.readOnlyHint === true;
  return !readOnly(task.expectedTool) && calls.every((c) => readOnly(c.name));
}

export function judge(task: Task, { steps }: Reply, tools: ToolDef[]): Attempt {
  const calls = steps.flat();
  const right = calls.filter((c) => c.name === task.expectedTool);
  let outcome: Outcome = "extra";
  if (calls.length === 0) outcome = "none";
  else if (right.length === 0) outcome = onlyLooked(task, calls, tools) ? "unfinished" : "wrong";
  else if (calls.length === 1) outcome = "exact";
  else if (steps.at(-1)?.length === 1 && onlyLooked(task, calls.slice(0, -1), tools)) outcome = "careful";
  const callsPerReply = steps.map((s) => s.length);
  if (right.length === 0 || Object.keys(task.expectedParams).length === 0) {
    return { outcome, calls, callsPerReply, argsCorrect: null, argMismatches: [] };
  }
  // When the right tool was called more than once, its best call counts.
  const best = right.map((c) => mismatches(task, c.args)).sort((a, b) => a.length - b.length)[0];
  return { outcome, calls, callsPerReply, argsCorrect: best.length === 0, argMismatches: best };
}

export async function runTasks(
  tasks: Task[],
  tools: ToolDef[],
  provider: Provider,
  runs = 1,
  onProgress?: (done: number, total: number) => void
): Promise<TaskResult[]> {
  const jobs = Array.from({ length: runs }, () => tasks).flat();
  let done = 0;
  const attempts = await pool(jobs, provider.concurrency, async (task): Promise<Attempt> => {
    let attempt: Attempt;
    try {
      attempt = judge(task, await provider.ask(task.request, tools, task.expectedTool), tools);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      attempt = { outcome: "error", calls: [], callsPerReply: [], argsCorrect: null, argMismatches: [], error };
    }
    onProgress?.(++done, jobs.length);
    return attempt;
  });
  return tasks.map((task, i) => ({
    task,
    attempts: Array.from({ length: runs }, (_, run) => attempts[run * tasks.length + i]),
  }));
}
