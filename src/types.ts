/** A tool exposed by the MCP server under test. */
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** A generated test task with ground-truth labels baked in at generation time. */
export interface Task {
  id: string;
  /** The realistic user request shown to the model under test. */
  request: string;
  /** The tool this task objectively requires (label is free by construction). */
  expectedTool: string;
  /** Parameter values embedded in the request text, checked against the actual call. */
  expectedParams: Record<string, string | number | boolean>;
  /** Set when the task deliberately targets a confusable tool pair. */
  adversarialAgainst?: string;
}

export interface TaskSet {
  version: 1;
  /** Hash of the toolset the tasks were generated for — reproducibility anchor. */
  toolsetHash: string;
  generator: string;
  createdAt: string;
  tasks: Task[];
}

/** What the model under test did with one task. */
export interface TaskResult {
  task: Task;
  /** Tool the model called, or null if it called nothing. */
  calledTool: string | null;
  calledArgs: Record<string, unknown>;
  selectionCorrect: boolean;
  /** Only meaningful when selection was correct. */
  paramsCorrect: boolean;
  paramMismatches: string[];
  /**
   * Set when calledTool is null because the provider itself failed (timeout,
   * rate limit, session limit) rather than the model genuinely declining to
   * call a tool. Scoring and reporting must not blame the model for these.
   */
  providerError?: string;
}

export interface ConfusionPair {
  expected: string;
  actual: string;
  count: number;
}

export interface ScanResult {
  server: string;
  provider: string;
  model: string;
  toolCount: number;
  taskCount: number;
  selectionAccuracy: number;
  parameterAccuracy: number;
  score: number;
  grade: string;
  confusionPairs: ConfusionPair[];
  /** Genuine no-tool-call decisions by the model — excludes provider errors. */
  noCallCount: number;
  /** Tasks that failed because the provider errored (not a model mistake). Grade reliability degrades as this grows. */
  errorCount: number;
  /**
   * Selection accuracy of a bag-of-words matcher on the same task set.
   * High baseline = tasks leak tool vocabulary and the grade is inflated.
   */
  lexicalBaseline?: number;
  results: TaskResult[];
}
