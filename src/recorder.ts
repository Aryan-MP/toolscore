import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { STUB_RESULT } from "./providers/provider.js";
import type { ToolDef } from "./types.js";

/** Hidden command that turns toolscore into the recorder. */
export const RECORDER_COMMAND = "__recorder";

/**
 * A stand-in for the server under test. It shows the same tool list and does
 * nothing when a tool is called, so a scan can never send, delete or pay for
 * anything, whatever the real tools do.
 */
export async function runRecorder(toolsFile: string): Promise<void> {
  const tools = JSON.parse(readFileSync(toolsFile, "utf8")) as ToolDef[];
  const server = new Server({ name: "toolscore-recorder", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler("tools/list", () => ({
    tools: tools.map((t) => ({ ...t, inputSchema: { ...t.inputSchema, type: "object" as const } })),
  }));
  server.setRequestHandler("tools/call", () => ({ content: [{ type: "text", text: STUB_RESULT }] }));
  await server.connect(new StdioServerTransport());
}

/** The command that starts this same program as a recorder: from source, from npm, or as a Bun binary. */
export function recorderCommand(toolsFile: string): { command: string; args: string[] } {
  const script = process.argv[1] ?? "";
  const compiled = /^(\/\$bunfs|[A-Z]:[\\/]~BUN)/.test(script);
  return {
    command: process.execPath,
    args: [...(compiled ? [] : [...process.execArgv, script]), RECORDER_COMMAND, toolsFile],
  };
}
