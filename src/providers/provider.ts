import type { ToolCall, ToolDef } from "../types.js";

/** How many replies a model gets to reach the right tool. */
export const MAX_STEPS = 5;

/** What every tool answers during a test. It must not look like a result, or the model reacts to it. */
export const STUB_RESULT =
  "Recorded. This is a test, so the tool did not run and there is no output. Go on as if it had worked.";

export interface Reply {
  /** The calls of each reply, in order. Several calls in one reply were made at the same time. */
  steps: ToolCall[][];
  /** Input tokens of the request, cached or not. */
  inputTokens?: number;
}

/** A model backend. It must throw when it fails, so that a failure is never counted as the model's choice. */
export interface Provider {
  name: string;
  model: string;
  /** How many requests may run at the same time. */
  concurrency: number;
  /**
   * Show the model the tools and one user request, and let it call whatever it wants.
   * The attempt ends with the first reply that calls `goal`, or after MAX_STEPS.
   */
  ask(request: string, tools: ToolDef[], goal?: string): Promise<Reply>;
  /** Free-form completion, used to write tasks and descriptions. */
  complete(prompt: string): Promise<string>;
}

/**
 * MCP allows tool names that the Claude API refuses, such as "files.read".
 * Returns tools with accepted names, and the way back to the original ones.
 */
export function withSafeNames(tools: ToolDef[]): { tools: ToolDef[]; original: (name: string) => string } {
  const back = new Map<string, string>();
  const safe = tools.map((tool) => {
    const base = tool.name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
    let name = base;
    for (let i = 2; back.has(name); i++) name = `${base}_${i}`;
    back.set(name, tool.name);
    return { ...tool, name };
  });
  return { tools: safe, original: (name) => back.get(name) ?? name };
}
