import type { Provider } from "./provider.js";
import { AnthropicProvider } from "./anthropic.js";
import { MockProvider } from "./mock.js";

export type { Provider, ToolCallResponse } from "./provider.js";

export function createProvider(name: string, model?: string): Provider {
  switch (name) {
    case "anthropic":
      return new AnthropicProvider(model);
    case "mock":
      return new MockProvider();
    default:
      throw new Error(
        `Unknown provider "${name}". Available: anthropic, mock. (claude-code and ollama adapters are planned for v0.2.)`
      );
  }
}
