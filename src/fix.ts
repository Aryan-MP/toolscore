import type { Provider } from "./providers/index.js";
import { isClean } from "./scoring.js";
import type { Attempt, ScanResult, Task, ToolDef } from "./types.js";

/** Attempts that say something about the descriptions. */
const isFailure = (a: Attempt) => !isClean(a) && a.outcome !== "error" && a.outcome !== "unfinished";

export interface Rewrite {
  tool: string;
  before: string;
  after: string;
}

/**
 * Splits the tasks of every tool in half. The writer learns from the practice half
 * and is judged on the other one. Judging it on requests it has read would reward
 * descriptions that fit those requests and nothing else.
 */
export function splitTasks(tasks: Task[]): { practice: Task[]; heldOut: Task[] } {
  const seen = new Map<string, number>();
  const practice: Task[] = [];
  const heldOut: Task[] = [];
  for (const task of tasks) {
    const n = seen.get(task.expectedTool) ?? 0;
    seen.set(task.expectedTool, n + 1);
    (n % 2 === 0 ? practice : heldOut).push(task);
  }
  return { practice, heldOut };
}

/** Every tool that was needed or called in an attempt that went wrong. */
export function problemTools(scan: ScanResult): string[] {
  const names = new Set<string>();
  for (const { task, attempts } of scan.results) {
    for (const attempt of attempts) {
      if (isFailure(attempt)) {
        for (const name of [task.expectedTool, ...attempt.calls.map((c) => c.name)]) names.add(name);
      }
    }
  }
  return [...names];
}

const REWRITE_PROMPT = (targets: ToolDef[], allTools: ToolDef[], evidence: string) => `
You are improving the tool descriptions of an MCP server. A test gave realistic user
requests to an AI model together with all the tools. Each request needs exactly one tool.
The failures below show where the model called the wrong tool, or called several tools
because it could not tell which one was right.

Rewrite the description of each tool under TARGETS so that a model reading all descriptions
side by side calls the one right tool and no other. Rules:
- State precisely WHAT the tool works on and WHEN to use it.
- Where two tools overlap, draw the line in both ("Use this for X; for Y use <other_tool>").
- Describe the kind of request, never the specific requests below. They are examples.
- Keep each description under 50 words. Do not change tool names or schemas.
- Describe the tool the author built. Do not invent behaviour.

TARGETS (rewrite these):
${JSON.stringify(targets, null, 2)}

ALL TOOLS (for context):
${JSON.stringify(allTools.map((t) => ({ name: t.name, description: t.description })), null, 2)}

OBSERVED FAILURES:
${evidence}

Reply with ONLY a JSON object mapping tool name to new description, no prose:
{"tool_name": "new description", ...}
`.trim();

export async function proposeRewrites(scan: ScanResult, tools: ToolDef[], writer: Provider): Promise<Rewrite[]> {
  const names = new Set(problemTools(scan));
  const targets = tools.filter((t) => names.has(t.name));
  if (targets.length === 0) return [];

  const evidence = new Set<string>();
  for (const { task, attempts } of scan.results) {
    for (const a of attempts) {
      if (!isFailure(a)) continue;
      const called = a.calls.map((c) => c.name).join(", ") || "nothing";
      evidence.add(`- "${task.request.slice(0, 300)}" needs ${task.expectedTool}; the model called ${called}`);
    }
  }

  const raw = await writer.complete(REWRITE_PROMPT(targets, tools, [...evidence].join("\n")));
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? "");
  } catch {
    throw new Error("Rewrite proposal was not valid JSON.");
  }
  return targets.flatMap((target) => {
    const after = parsed[target.name];
    return typeof after === "string" && after.length > 0 && after !== target.description
      ? [{ tool: target.name, before: target.description, after }]
      : [];
  });
}

/** Returns a copy of the tools with the proposed descriptions. */
export function applyRewrites(tools: ToolDef[], rewrites: Rewrite[]): ToolDef[] {
  const after = new Map(rewrites.map((r) => [r.tool, r.after]));
  return tools.map((t) => ({ ...t, description: after.get(t.name) ?? t.description }));
}
