import { createHash, randomUUID } from "node:crypto";
import { pool } from "../pool.js";
import type { Provider } from "../providers/index.js";
import type { Task, TaskSet, ToolDef } from "../types.js";
import { findConfusablePairs } from "./similarity.js";

export function toolsetHash(tools: ToolDef[]): string {
  const canonical = JSON.stringify(
    [...tools].sort((a, b) => a.name.localeCompare(b.name))
  );
  return createHash("sha256").update(canonical).digest("hex").slice(0, 12);
}

interface SchemaProps {
  properties?: Record<string, { type?: string; description?: string }>;
  required?: string[];
}

/** A model is right to avoid these, so no request may have one as its answer. */
export const isDeprecated = (tool: ToolDef): boolean => /\bdeprecated\b/i.test(tool.description);

const SAMPLE_STRINGS = ["quarterly report", "deployment checklist", "onboarding guide", "pricing update"];
const SAMPLE_NUMBERS = [3, 12, 42, 7];

/**
 * Deterministic, schema-driven task generation. No model calls; used by the
 * keyless demo and as a floor for the pipeline. Real scans use generateWithLlm.
 */
export function generateTemplate(tools: ToolDef[], tasksPerTool: number): Task[] {
  const tasks: Task[] = [];
  for (const tool of tools.filter((t) => !isDeprecated(t))) {
    const schema = tool.inputSchema as SchemaProps;
    const props = Object.entries(schema.properties ?? {});
    for (let i = 0; i < tasksPerTool; i++) {
      const expectedParams: Task["expectedParams"] = {};
      const paramPhrases: string[] = [];
      for (const [key, prop] of props.slice(0, 2)) {
        if (prop.type === "number" || prop.type === "integer") {
          const v = SAMPLE_NUMBERS[(i + key.length) % SAMPLE_NUMBERS.length];
          expectedParams[key] = v;
          paramPhrases.push(`${key.replace(/_/g, " ")} ${v}`);
        } else if (prop.type === "string") {
          const v = SAMPLE_STRINGS[(i + key.length) % SAMPLE_STRINGS.length];
          expectedParams[key] = v;
          paramPhrases.push(`"${v}"`);
        }
      }
      const action = tool.name.replace(/_/g, " ");
      const detail = paramPhrases.length > 0 ? ` for ${paramPhrases.join(", ")}` : "";
      tasks.push({
        id: randomUUID().slice(0, 8),
        request: `I need you to ${action}${detail}.`,
        expectedTool: tool.name,
        expectedParams,
      });
    }
  }
  return tasks;
}

const GENERATION_PROMPT = (tool: ToolDef, allTools: ToolDef[], n: number, adversary?: ToolDef) => `
You are generating evaluation tasks for an AI agent toolset.

Write ${n} realistic user requests that OBJECTIVELY require the tool "${tool.name}" and no other tool from the list below. Rules:
- ANTI-LEAKAGE (most important rule): never use the tool's name, nor the distinctive nouns or verbs from its name or description, anywhere in the request. Describe the user's GOAL and SITUATION in the user's own words. If a bag-of-words keyword matcher could route the request to the right tool, the task is a failure. Example: for a create_note tool, "I keep forgetting what we agreed in standups, capture this somewhere for me: ..." is good; "create a note saying ..." is a failure.
- The correct tool must be inferable from what the user is trying to accomplish, never from vocabulary overlap.
- Embed 1-2 concrete parameter values (names, dates, quantities, exact strings in double quotes) that map to the tool's input schema, and record them in expectedParams with the schema's exact property names.
- The request must be unambiguous: a competent human dispatcher reading all tool descriptions would choose "${tool.name}" with certainty.
${adversary ? `- ADVERSARIAL MODE: phrase each request so it superficially resembles a job for "${adversary.name}", while remaining objectively a job for "${tool.name}". Live in the overlap zone.` : ""}

Target tool:
${JSON.stringify(tool, null, 2)}

Full toolset (for disambiguation):
${JSON.stringify(allTools.map((t) => ({ name: t.name, description: t.description })), null, 2)}

Reply with ONLY a JSON array, no prose:
[{"request": "...", "expectedParams": {"param_name": "value"}}]
`.trim();

const FITS: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number",
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === "boolean",
  array: Array.isArray,
};

/** Keeps the values a correct call could really have. A slip of the writer must not count against the model. */
export function usableParams(tool: ToolDef, params: unknown): Task["expectedParams"] {
  const props = (tool.inputSchema as SchemaProps).properties ?? {};
  if (typeof params !== "object" || params === null) return {};
  return Object.fromEntries(
    Object.entries(params).filter(([key, value]) => {
      if (!Object.hasOwn(props, key) || value === null) return false;
      return (FITS[String(props[key]?.type)] ?? (() => true))(value);
    })
  );
}

export interface GenerationResult {
  tasks: Task[];
  /** Count of generation batches that failed outright (provider error, unparseable reply). */
  failedBatches: number;
}

export async function generateWithLlm(
  tools: ToolDef[],
  generator: Provider,
  tasksPerTool: number
): Promise<GenerationResult> {
  const current = tools.filter((t) => !isDeprecated(t));
  const confusable = findConfusablePairs(current);
  const byName = new Map(current.map((t) => [t.name, t]));
  const batches: Array<{ tool: ToolDef; n: number; adversary?: ToolDef }> = [];

  for (const tool of current) {
    const adversaryName = confusable.find((p) => p.a === tool.name || p.b === tool.name);
    const adversary = adversaryName
      ? byName.get(adversaryName.a === tool.name ? adversaryName.b : adversaryName.a)
      : undefined;

    // Split the budget: plain tasks, plus adversarial ones when a confusable twin exists.
    const plainCount = adversary ? Math.ceil(tasksPerTool / 2) : tasksPerTool;
    const advCount = tasksPerTool - plainCount;

    batches.push({ tool, n: plainCount });
    if (advCount > 0 && adversary) batches.push({ tool, n: advCount, adversary });
  }

  // A failed batch costs a few tasks, not the scan, but the caller must not cache an incomplete set.
  let failedBatches = 0;
  const written = await pool(batches, generator.concurrency, async ({ tool, n, adversary }): Promise<Task[]> => {
    let raw = "";
    try {
      raw = await generator.complete(GENERATION_PROMPT(tool, tools, n, adversary));
    } catch (e) {
      console.error(`  warning: task generation failed for ${tool.name}: ${e instanceof Error ? e.message : e}`);
    }
    const tasks = extractJsonArray(raw).flatMap((item): Task[] =>
      typeof item?.request !== "string" || item.request.length < 10
        ? []
        : [{
            id: randomUUID().slice(0, 8),
            request: item.request,
            expectedTool: tool.name,
            expectedParams: usableParams(tool, item.expectedParams),
            ...(adversary ? { adversarialAgainst: adversary.name } : {}),
          }]
    );
    if (tasks.length === 0) failedBatches++;
    return tasks;
  });
  return { tasks: written.flat(), failedBatches };
}

function extractJsonArray(raw: string): Array<{ request?: unknown; expectedParams?: unknown } | null> {
  const match = raw.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[0]);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function buildTaskSet(tools: ToolDef[], generator: string, tasks: Task[]): TaskSet {
  return {
    version: 1,
    toolsetHash: toolsetHash(tools),
    generator,
    createdAt: new Date().toISOString(),
    tasks,
  };
}
