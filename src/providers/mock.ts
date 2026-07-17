import type { ToolDef } from "../types.js";
import type { Provider, ToolCallResponse } from "./provider.js";

const STOPWORDS = new Set([
  "a", "an", "the", "to", "for", "of", "in", "on", "and", "or", "with",
  "get", "this", "that", "is", "are", "my", "me", "please", "i", "you",
]);

function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w))
  );
}

/**
 * Keyless provider for demos and pipeline tests. Selects tools by naive
 * bag-of-words overlap between the request and each tool's name+description —
 * which, usefully, exhibits exactly the confusion behavior real models show
 * on vaguely-described, overlapping toolsets.
 */
export class MockProvider implements Provider {
  name = "mock";
  model = "mock-lexical";

  async selectTool(request: string, tools: ToolDef[]): Promise<ToolCallResponse | null> {
    const reqTokens = tokens(request);
    let best: ToolDef | null = null;
    let bestScore = 0;
    for (const tool of tools) {
      const toolTokens = tokens(`${tool.name.replace(/_/g, " ")} ${tool.description}`);
      let overlap = 0;
      for (const t of reqTokens) if (toolTokens.has(t)) overlap++;
      if (overlap > bestScore) {
        bestScore = overlap;
        best = tool;
      }
    }
    if (!best || bestScore === 0) return null;

    const args: Record<string, unknown> = {};
    const schema = best.inputSchema as { properties?: Record<string, { type?: string }> };
    for (const [key, prop] of Object.entries(schema.properties ?? {})) {
      // Lift quoted strings, emails, or trailing numbers from the request as naive arguments.
      const quoted = request.match(/"([^"]+)"/);
      const number = request.match(/\b(\d+(?:\.\d+)?)\b/);
      if (prop.type === "number" || prop.type === "integer") {
        if (number) args[key] = Number(number[1]);
      } else if (quoted) {
        args[key] = quoted[1];
      }
    }
    return { toolName: best.name, arguments: args };
  }

  async complete(): Promise<string> {
    throw new Error(
      "The mock provider cannot generate tasks — it only exercises the scan pipeline. Task generation for real scans needs a model provider (e.g. --provider anthropic)."
    );
  }
}
