/** A tool exposed by the MCP server under test. */
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The server's own hints. Only readOnlyHint matters here. */
  annotations?: { readOnlyHint?: boolean; [hint: string]: unknown };
}

/** A user request written for one tool, so the right answer is known before any model sees it. */
export interface Task {
  id: string;
  request: string;
  expectedTool: string;
  /** Values the request states, checked against the arguments of the call. */
  expectedParams: Record<string, unknown>;
  /** Set when the request was written to look like a job for this other tool. */
  adversarialAgainst?: string;
}

export interface TaskSet {
  version: 1;
  /** Hash of the tool list the tasks were written for. */
  toolsetHash: string;
  /** Which model wrote them. */
  generator: string;
  createdAt: string;
  tasks: Task[];
}

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

/**
 * exact:   the right tool, called once, and nothing else.
 * careful: the right tool changes something, and the model only looked first.
 * extra:   the right tool, plus calls the task did not need.
 * unfinished: the right tool changes something, and the model only looked and never got there.
 * wrong:   calls, but never the right tool.
 * none:    the model answered without a tool.
 * error:   the provider failed, which says nothing about the tools.
 */
export type Outcome = "exact" | "careful" | "extra" | "unfinished" | "wrong" | "none" | "error";

/** One attempt at one task: every call up to and including the reply with the right tool. */
export interface Attempt {
  outcome: Outcome;
  calls: ToolCall[];
  /** How many of the calls came in each reply, in order. */
  callsPerReply: number[];
  /** Null when there was nothing to check: no right call, or no expected values. */
  argsCorrect: boolean | null;
  argMismatches: string[];
  error?: string;
}

export interface TaskResult {
  task: Task;
  attempts: Attempt[];
}

/** A share between 0 and 1 with its 95% interval. */
export interface Rate {
  rate: number;
  low: number;
  high: number;
  /** Number of independent tasks behind it. Repeats of a task do not add to it. */
  n: number;
}

/** `count` attempts at a task for `expected` also called, or only called, `called`. */
export interface Pair {
  expected: string;
  called: string;
  count: number;
}

export interface ScanResult {
  version: 2;
  server: string;
  provider: string;
  model: string;
  generator: string;
  toolsetHash: string;
  toolCount: number;
  taskCount: number;
  runs: number;
  outcomes: Record<Outcome, number>;
  /** The right tool and no needless call: exact or careful. */
  clean: Rate;
  /** The right tool was among the calls. This is what most accuracy numbers mean. */
  found: Rate;
  /** Right values, among attempts that found the right tool and had values to check. */
  args: Rate;
  /** Calls made per task. */
  callsPerTask: number;
  overlaps: Pair[];
  mixups: Pair[];
  /** Input tokens the tool list adds to every request. */
  definitionTokens?: number;
  /** Share a plain word matcher gets right. High means the requests give the answer away. */
  lexicalBaseline?: number;
  results: TaskResult[];
}
