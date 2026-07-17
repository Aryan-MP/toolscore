import type { ToolDef } from "../types.js";

export interface ToolCallResponse {
  toolName: string;
  arguments: Record<string, unknown>;
}

/**
 * A model backend. Kept deliberately minimal so adapters can be raw APIs
 * (Anthropic, OpenAI, Gemini), CLI harnesses (claude-code), or local (ollama).
 */
export interface Provider {
  name: string;
  model: string;
  /**
   * Present the full toolset and one user request; return the first tool call
   * the model makes, or null if it answers without calling a tool.
   */
  selectTool(request: string, tools: ToolDef[]): Promise<ToolCallResponse | null>;
  /** Free-form completion, used by the task generator and judge. */
  complete(prompt: string): Promise<string>;
}
