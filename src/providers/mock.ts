import type { ToolDef } from "../types.js";
import type { Provider, Reply } from "./provider.js";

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
 * A word matcher, not a model: it calls the one tool whose name and description
 * share the most words with the request. It runs the offline demo, and it is the
 * baseline that shows when requests give the answer away.
 */
export class MockProvider implements Provider {
  name = "mock";
  model = "word-matcher";
  concurrency = 8;

  async ask(request: string, tools: ToolDef[]): Promise<Reply> {
    const wanted = tokens(request);
    let best: ToolDef | undefined;
    let bestScore = 0;
    for (const tool of tools) {
      let score = 0;
      for (const t of tokens(`${tool.name.replace(/_/g, " ")} ${tool.description}`)) if (wanted.has(t)) score++;
      if (score > bestScore) {
        bestScore = score;
        best = tool;
      }
    }
    if (!best) return { steps: [] };

    const args: Record<string, unknown> = {};
    const quoted = request.match(/"([^"]+)"/);
    const number = request.match(/\b(\d+(?:\.\d+)?)\b/);
    const schema = best.inputSchema as { properties?: Record<string, { type?: string }> };
    for (const [key, prop] of Object.entries(schema.properties ?? {})) {
      if (prop.type === "number" || prop.type === "integer") {
        if (number) args[key] = Number(number[1]);
      } else if (quoted) {
        args[key] = quoted[1];
      }
    }
    return { steps: [[{ name: best.name, args }]] };
  }

  async complete(): Promise<string> {
    throw new Error("The mock provider cannot write tasks or descriptions. Use --provider anthropic or claude-code.");
  }
}
