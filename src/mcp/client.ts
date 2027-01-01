import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { ToolDef } from "../types.js";

export interface McpConnection {
  tools: ToolDef[];
  close: () => Promise<void>;
}

/**
 * Spawn a stdio MCP server from a shell-style command string and list its tools.
 * The server gets `timeoutMs` in total to start and answer. If anything fails,
 * its process is stopped before the error is thrown.
 */
export async function connectStdio(commandLine: string, timeoutMs = 60_000): Promise<McpConnection> {
  const parts = commandLine.match(/(?:[^\s"]+|"[^"]*")+/g)?.map((p) => p.replace(/^"|"$/g, ""));
  if (!parts || parts.length === 0) {
    throw new Error(`Cannot parse server command: ${commandLine}`);
  }
  const transport = new StdioClientTransport({
    command: parts[0],
    args: parts.slice(1),
  });
  // The SDK closes the transport itself when the handshake fails, without waiting
  // for the process to end, and a second close() returns at once. Sharing one
  // promise lets us wait for the real shutdown (stdin end, SIGTERM, SIGKILL).
  const closeTransport = transport.close.bind(transport);
  let closing: Promise<void> | undefined;
  transport.close = () => (closing ??= closeTransport());

  const client = new Client({ name: "toolscore", version: "0.1.0" });
  const deadline = Date.now() + timeoutMs;
  const remaining = () => ({ timeout: Math.max(1, deadline - Date.now()) });
  const tools: ToolDef[] = [];
  try {
    await client.connect(transport, remaining());
    let cursor: string | undefined;
    do {
      const page = await client.listTools({ cursor }, remaining());
      for (const t of page.tools) {
        tools.push({
          name: t.name,
          description: t.description ?? "",
          inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object" },
        });
      }
      cursor = page.nextCursor;
    } while (cursor);
  } catch (err) {
    await transport.close();
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not get the tool list from MCP server ${commandLine}: ${reason}`);
  }

  return {
    tools,
    close: () => client.close(),
  };
}
