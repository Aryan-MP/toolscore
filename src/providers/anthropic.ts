import Anthropic from "@anthropic-ai/sdk";
import type { ToolDef } from "../types.js";
import type { Provider, ToolCallResponse } from "./provider.js";

export class AnthropicProvider implements Provider {
  name = "anthropic";
  private client: Anthropic;

  constructor(public model: string = "claude-sonnet-5") {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error(
        "ANTHROPIC_API_KEY is not set. toolscore is BYOK — export your key, or use --provider mock to try the pipeline without one."
      );
    }
    this.client = new Anthropic();
  }

  async selectTool(request: string, tools: ToolDef[]): Promise<ToolCallResponse | null> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 1024,
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Tool["input_schema"],
      })),
      messages: [{ role: "user", content: request }],
    });
    const toolUse = response.content.find((b) => b.type === "tool_use");
    if (!toolUse || toolUse.type !== "tool_use") return null;
    return { toolName: toolUse.name, arguments: toolUse.input as Record<string, unknown> };
  }

  async complete(prompt: string): Promise<string> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 4096,
      messages: [{ role: "user", content: prompt }],
    });
    const text = response.content.find((b) => b.type === "text");
    return text && text.type === "text" ? text.text : "";
  }
}
