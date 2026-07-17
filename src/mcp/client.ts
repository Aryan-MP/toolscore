import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { ToolDef } from "../types.js";

export interface McpConnection {
  tools: ToolDef[];
  close: () => Promise<void>;
}

/** Spawn a stdio MCP server from a shell-style command string and list its tools. */
export async function connectStdio(commandLine: string): Promise<McpConnection> {
  const parts = commandLine.match(/(?:[^\s"]+|"[^"]*")+/g)?.map((p) => p.replace(/^"|"$/g, ""));
  if (!parts || parts.length === 0) {
    throw new Error(`Cannot parse server command: ${commandLine}`);
  }
  const transport = new StdioClientTransport({
    command: parts[0],
    args: parts.slice(1),
  });
  const client = new Client({ name: "toolscore", version: "0.1.0" });
  await client.connect(transport);

  const listed = await client.listTools();
  const tools: ToolDef[] = listed.tools.map((t) => ({
    name: t.name,
    description: t.description ?? "",
    inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object" },
  }));

  return {
    tools,
    close: () => client.close(),
  };
}
