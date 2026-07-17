import type { Provider } from "./providers/index.js";
import type { Task, TaskResult, ToolDef } from "./types.js";

function normalize(value: unknown): string {
  if (typeof value === "number") return String(value);
  return String(value ?? "").trim().toLowerCase();
}

function checkParams(task: Task, args: Record<string, unknown>): { ok: boolean; mismatches: string[] } {
  const mismatches: string[] = [];
  for (const [key, expected] of Object.entries(task.expectedParams)) {
    const actual = args[key];
    if (actual === undefined) {
      mismatches.push(`${key}: missing (expected ${JSON.stringify(expected)})`);
    } else if (normalize(actual) !== normalize(expected)) {
      mismatches.push(`${key}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
  }
  return { ok: mismatches.length === 0, mismatches };
}

export async function runTasks(
  tasks: Task[],
  tools: ToolDef[],
  provider: Provider,
  concurrency = 4,
  onProgress?: (done: number, total: number) => void
): Promise<TaskResult[]> {
  const results: TaskResult[] = new Array(tasks.length);
  let next = 0;
  let done = 0;

  async function worker() {
    while (next < tasks.length) {
      const index = next++;
      const task = tasks[index];
      let calledTool: string | null = null;
      let calledArgs: Record<string, unknown> = {};
      try {
        const call = await provider.selectTool(task.request, tools);
        if (call) {
          calledTool = call.toolName;
          calledArgs = call.arguments;
        }
      } catch (err) {
        // A provider error counts as a failed selection but must not kill the scan.
        calledTool = null;
        calledArgs = { __error: String(err) };
      }
      const selectionCorrect = calledTool === task.expectedTool;
      const params = selectionCorrect ? checkParams(task, calledArgs) : { ok: false, mismatches: [] };
      results[index] = {
        task,
        calledTool,
        calledArgs,
        selectionCorrect,
        paramsCorrect: params.ok,
        paramMismatches: params.mismatches,
      };
      done++;
      onProgress?.(done, tasks.length);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
  return results;
}
