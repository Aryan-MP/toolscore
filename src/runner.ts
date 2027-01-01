import type { Provider } from "./providers/index.js";
import type { Task, TaskResult, ToolDef } from "./types.js";

function normalize(value: unknown): string {
  if (typeof value === "number") return String(value);
  return String(value ?? "").trim().toLowerCase();
}

function words(s: string): string[] {
  return s.split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * String params get fuzzy matching, not exact equality. A model that answers
 * "Prisma database usage examples" for an expected "database ORM usage
 * examples" got the parameter right in every way that matters: it's a
 * reasonable paraphrase of a free-text query, not a wrong value. Exact
 * equality here was producing false negatives that dragged parameter
 * accuracy down for reasons that had nothing to do with tool-use skill.
 * Numbers/booleans still require exact equality; those aren't paraphrasable.
 */
function stringsMatch(expected: string, actual: string): boolean {
  const e = normalize(expected);
  const a = normalize(actual);
  if (e === a) return true;
  if (e.length === 0 || a.length === 0) return false;
  if (a.includes(e) || e.includes(a)) return true;
  const eTok = new Set(words(e));
  if (eTok.size === 0) return false;
  const aTok = new Set(words(a));
  let overlap = 0;
  for (const t of eTok) if (aTok.has(t)) overlap++;
  return overlap / eTok.size >= 0.6;
}

/** Generated labels can hold lists and objects too, whatever the tool's schema asks for. */
function valuesMatch(expected: unknown, actual: unknown): boolean {
  if (typeof expected === "string" && typeof actual === "string") return stringsMatch(expected, actual);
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
  return normalize(actual) === normalize(expected);
}

function checkParams(task: Task, args: Record<string, unknown>): { ok: boolean; mismatches: string[] } {
  const mismatches: string[] = [];
  for (const [key, expected] of Object.entries(task.expectedParams)) {
    const actual = args[key];
    if (actual === undefined) {
      mismatches.push(`${key}: missing (expected ${JSON.stringify(expected)})`);
      continue;
    }
    if (!valuesMatch(expected, actual)) {
      mismatches.push(`${key}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
  }
  return { ok: mismatches.length === 0, mismatches };
}

function toResult(
  task: Task,
  call: { toolName: string; arguments: Record<string, unknown> } | null,
  providerError?: string
): TaskResult {
  const calledTool = call?.toolName ?? null;
  const calledArgs = call?.arguments ?? {};
  const selectionCorrect = calledTool === task.expectedTool;
  const params = selectionCorrect ? checkParams(task, calledArgs) : { ok: false, mismatches: [] };
  return {
    task,
    calledTool,
    calledArgs,
    selectionCorrect,
    paramsCorrect: params.ok,
    paramMismatches: params.mismatches,
    ...(providerError ? { providerError } : {}),
  };
}

/** One selectTool call per task: the universal fallback every provider supports. */
async function runUnbatched(
  tasks: Task[],
  tools: ToolDef[],
  provider: Provider,
  concurrency: number,
  onProgress?: (done: number, total: number) => void
): Promise<TaskResult[]> {
  const results: TaskResult[] = new Array(tasks.length);
  let next = 0;
  let done = 0;

  async function worker() {
    while (next < tasks.length) {
      const index = next++;
      const task = tasks[index];
      try {
        const call = await provider.selectTool(task.request, tools);
        results[index] = toResult(task, call);
      } catch (err) {
        results[index] = toResult(task, null, err instanceof Error ? err.message : String(err));
      }
      done++;
      onProgress?.(done, tasks.length);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
  return results;
}

/** Groups of `batchSize` tasks per provider call: cuts invocation count for
 * providers that bill per call (e.g. a CLI harness charging one session/call). */
async function runBatched(
  tasks: Task[],
  tools: ToolDef[],
  provider: Provider & Required<Pick<Provider, "selectToolBatch">>,
  batchSize: number,
  concurrency: number,
  onProgress?: (done: number, total: number) => void
): Promise<TaskResult[]> {
  const batches: Task[][] = [];
  for (let i = 0; i < tasks.length; i += batchSize) batches.push(tasks.slice(i, i + batchSize));

  const results: TaskResult[] = new Array(tasks.length);
  let next = 0;
  let done = 0;

  async function worker() {
    while (next < batches.length) {
      const batchIndex = next++;
      const batch = batches[batchIndex];
      const offset = batchIndex * batchSize;
      try {
        const calls = await provider.selectToolBatch(
          batch.map((t) => t.request),
          tools
        );
        batch.forEach((task, i) => {
          results[offset + i] = toResult(task, calls[i] ?? null);
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        batch.forEach((task, i) => {
          results[offset + i] = toResult(task, null, message);
        });
      }
      done += batch.length;
      onProgress?.(done, tasks.length);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));
  return results;
}

export async function runTasks(
  tasks: Task[],
  tools: ToolDef[],
  provider: Provider,
  concurrency = 4,
  onProgress?: (done: number, total: number) => void
): Promise<TaskResult[]> {
  if (provider.selectToolBatch) {
    const batchSize = Math.max(1, provider.batchSize ?? 5);
    return runBatched(
      tasks,
      tools,
      provider as Provider & Required<Pick<Provider, "selectToolBatch">>,
      batchSize,
      concurrency,
      onProgress
    );
  }
  return runUnbatched(tasks, tools, provider, concurrency, onProgress);
}
