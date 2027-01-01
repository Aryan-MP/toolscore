import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { envWithoutClaude, withoutSecrets } from "../secrets.js";
import type { ToolDef } from "../types.js";

/** Where the server under test is: a command to start, or an address. */
export type Target = { stdio: string } | { http: string; headers?: Record<string, string> };

/** For messages and saved results. */
export const targetName = (t: Target): string => withoutSecrets("stdio" in t ? t.stdio : t.http);

function splitCommand(line: string): { command: string; args: string[] } {
  const [command, ...args] = (line.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []).map((p) => p.replace(/"/g, ""));
  if (!command) throw new Error(`Cannot parse server command: ${line}`);
  return { command, args };
}

function httpTransport(target: { http: string; headers?: Record<string, string> }): StreamableHTTPClientTransport {
  if (!URL.canParse(target.http)) throw new Error("--http needs a full address, such as https://example.com/mcp.");
  return new StreamableHTTPClientTransport(new URL(target.http), { requestInit: { headers: target.headers } });
}

/**
 * Reads the tool list and disconnects. That is all toolscore ever asks of the
 * real server: no tool is called. The server gets `timeoutMs` in total, and its
 * process is stopped whatever happens.
 */
export async function listTools(target: Target, timeoutMs = 60_000): Promise<ToolDef[]> {
  const transport = "stdio" in target ? new StdioClientTransport({ ...splitCommand(target.stdio), env: envWithoutClaude() }) : httpTransport(target);
  // A failed handshake closes the transport without waiting for the process to end, and a
  // second close() returns at once. Sharing one promise lets us wait for the real shutdown.
  const closeTransport = transport.close.bind(transport);
  let closing: Promise<void> | undefined;
  transport.close = () => (closing ??= closeTransport());

  const client = new Client(
    { name: "toolscore", version: "1.0.0" },
    // Over HTTP it is safe to ask for the 2026-07-28 protocol first. Old stdio servers can hang on that question.
    "http" in target ? { versionNegotiation: { mode: "auto" } } : {}
  );
  const deadline = Date.now() + timeoutMs;
  const remaining = () => ({ timeout: Math.max(1, deadline - Date.now()) });
  try {
    await client.connect(transport, remaining());
    const { tools } = await client.listTools(undefined, remaining());
    return tools.map((t) => ({
      name: t.name,
      description: t.description ?? "",
      inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object" },
      ...(t.annotations ? { annotations: t.annotations } : {}),
    }));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not get the tool list from ${targetName(target)}: ${reason}`);
  } finally {
    await transport.close();
  }
}
