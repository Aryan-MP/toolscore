import Anthropic from "@anthropic-ai/sdk";
import type { ToolDef } from "../types.js";
import { MAX_STEPS, STUB_RESULT, withSafeNames } from "./provider.js";
import type { Provider, Reply } from "./provider.js";

export class AnthropicProvider implements Provider {
  name = "anthropic";
  concurrency = 4;
  private client: Anthropic;

  constructor(public model: string) {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error(
        "ANTHROPIC_API_KEY is not set. Export your key, use --provider claude-code for a Claude subscription, or --provider mock to try the pipeline without a model."
      );
    }
    this.client = new Anthropic({ maxRetries: 4 });
  }

  async ask(request: string, tools: ToolDef[], goal?: string): Promise<Reply> {
    const safe = withSafeNames(tools);
    // The list is the same for every task, so all but the first request read it from the cache.
    const list = safe.tools.map((t, i) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema as Anthropic.Tool["input_schema"],
      ...(i === safe.tools.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
    }));
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: request }];
    const reply: Reply = { steps: [] };
    for (let step = 0; step < MAX_STEPS; step++) {
      const response = await this.client.messages.create({
        model: this.model,
        max_tokens: 4096,
        messages,
        tools: list,
      });
      if (response.stop_reason === "max_tokens" || response.stop_reason === "refusal") {
        throw new Error(`The reply ended early (${response.stop_reason}).`);
      }
      const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens } = response.usage;
      reply.inputTokens ??= input_tokens + (cache_creation_input_tokens ?? 0) + (cache_read_input_tokens ?? 0);

      const uses = response.content.filter((block) => block.type === "tool_use");
      if (uses.length === 0) break;
      const calls = uses.map((u) => ({
        name: safe.original(u.name),
        args: (u.input ?? {}) as Record<string, unknown>,
      }));
      reply.steps.push(calls);
      if (calls.some((c) => c.name === goal)) break;
      messages.push(
        { role: "assistant", content: response.content },
        { role: "user", content: uses.map((u) => ({ type: "tool_result", tool_use_id: u.id, content: STUB_RESULT })) }
      );
    }
    return reply;
  }

  async complete(prompt: string): Promise<string> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 16_000,
      messages: [{ role: "user", content: prompt }],
    });
    return response.content.map((block) => (block.type === "text" ? block.text : "")).join("");
  }
}
