import type { Provider } from "./providers/index.js";
import type { ScanResult, ToolDef } from "./types.js";

export interface Rewrite {
  tool: string;
  before: string;
  after: string;
}

/**
 * Tools worth rewriting: every tool on either side of a confusion pair, plus
 * tools whose tasks failed selection some other way (wrong pick, no call).
 * Provider errors say nothing about a tool, so they are left out.
 */
export function problemTools(scan: ScanResult): string[] {
  const names = new Set<string>();
  for (const p of scan.confusionPairs) {
    names.add(p.expected);
    names.add(p.actual);
  }
  for (const r of scan.results) {
    if (!r.selectionCorrect && !r.providerError) names.add(r.task.expectedTool);
  }
  return [...names];
}

const REWRITE_PROMPT = (
  targets: ToolDef[],
  allTools: ToolDef[],
  evidence: string
) => `
You are fixing an MCP server whose tool descriptions confuse AI models. A benchmark
ran realistic user requests against the toolset; the failures below show which tools
models mix up and why.

Rewrite the description of each tool listed under TARGETS so that a model reading all
descriptions side by side can pick the right tool every time. Rules:
- State precisely WHAT the tool operates on and WHEN to use it.
- Where two tools overlap, add an explicit boundary in both ("Use this for X; for Y use <other_tool>").
- Keep each description under 50 words. Do not change tool names or schemas.
- Preserve the original intent: describe the tool the author built, don't invent behavior.

TARGETS (rewrite these):
${JSON.stringify(targets.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })), null, 2)}

FULL TOOLSET (for context, only rewrite the targets):
${JSON.stringify(allTools.map((t) => ({ name: t.name, description: t.description })), null, 2)}

OBSERVED FAILURES:
${evidence}

Reply with ONLY a JSON object mapping tool name to new description, no prose:
{"tool_name": "new description", ...}
`.trim();

export async function proposeRewrites(
  scan: ScanResult,
  tools: ToolDef[],
  provider: Provider
): Promise<Rewrite[]> {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const targets = problemTools(scan)
    .map((n) => byName.get(n))
    .filter((t): t is ToolDef => t !== undefined);
  if (targets.length === 0) return [];

  const evidenceLines: string[] = [];
  for (const p of scan.confusionPairs) {
    evidenceLines.push(`- expected ${p.expected}, model called ${p.actual} (×${p.count})`);
  }
  for (const r of scan.results) {
    if (r.selectionCorrect || r.providerError) continue;
    evidenceLines.push(
      `- request "${r.task.request.slice(0, 140)}" → expected ${r.task.expectedTool}, got ${r.calledTool ?? "no call"}`
    );
  }

  const raw = await provider.complete(REWRITE_PROMPT(targets, tools, evidenceLines.join("\n")));
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? "");
  } catch {
    throw new Error("Rewrite proposal was not valid JSON.");
  }

  const rewrites: Rewrite[] = [];
  for (const target of targets) {
    const after = parsed[target.name];
    if (typeof after === "string" && after.length > 0 && after !== target.description) {
      rewrites.push({ tool: target.name, before: target.description, after });
    }
  }
  return rewrites;
}

/** Return a copy of the toolset with the proposed descriptions applied. */
export function applyRewrites(tools: ToolDef[], rewrites: Rewrite[]): ToolDef[] {
  const byName = new Map(rewrites.map((r) => [r.tool, r.after]));
  return tools.map((t) => {
    const after = byName.get(t.name);
    return after ? { ...t, description: after } : t;
  });
}
