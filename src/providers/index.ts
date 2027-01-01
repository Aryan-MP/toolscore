import { AnthropicProvider } from "./anthropic.js";
import { ClaudeCodeProvider } from "./claude-code.js";
import { MockProvider } from "./mock.js";
import type { Provider } from "./provider.js";

export type { Provider, Reply } from "./provider.js";

export const DEFAULT_MODEL = "claude-sonnet-5-6";

export function createProvider(name: string, model = DEFAULT_MODEL): Provider {
  switch (name) {
    case "anthropic":
      return new AnthropicProvider(model);
    case "claude-code":
      return new ClaudeCodeProvider(model);
    case "mock":
      return new MockProvider();
    default:
      throw new Error(`Unknown provider "${name}". Available: anthropic, claude-code, mock.`);
  }
}
