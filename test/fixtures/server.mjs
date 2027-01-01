// Minimal stdio MCP server that misbehaves on demand.
// Usage: node server.mjs <mode> [pid-file]
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";

const [mode, pidFile] = process.argv.slice(2);
if (pidFile) writeFileSync(pidFile, String(process.pid));

if (mode === "crash") {
  console.error("fixture: refusing to start");
  process.exit(3);
}

// "hang" and "list-error" ignore SIGTERM and a closed stdin, like a stuck server.
// The timer is only a safety net so that a failing test cannot leak a process for long.
if (mode === "hang" || mode === "list-error") {
  process.on("SIGTERM", () => {});
  process.stdin.on("error", () => {}); // a client that vanishes can reset the pipe
  setTimeout(() => process.exit(0), 30_000);
}

const tool = (name) => ({
  name,
  description: `Handles ${name}`,
  inputSchema: { type: "object", properties: { title: { type: "string" } } },
});
const reply = (id, body) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...body })}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (mode === "hang") return;
  if (msg.method === "initialize") {
    reply(msg.id, {
      result: {
        protocolVersion: msg.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1.0.0" },
      },
    });
  }
  if (msg.method !== "tools/list") return;
  switch (mode) {
    case "exit-before-list":
      process.exit(0);
    case "list-error":
      return reply(msg.id, { error: { code: -32603, message: "fixture list failure" } });
    case "no-tools":
      return reply(msg.id, { result: { tools: [] } });
    case "paged":
      return msg.params?.cursor === "page-2"
        ? reply(msg.id, { result: { tools: [tool("second_tool")] } })
        : reply(msg.id, { result: { tools: [tool("first_tool")], nextCursor: "page-2" } });
    case "exit-after-list":
      reply(msg.id, { result: { tools: [tool("save_memo")] } });
      return setTimeout(() => process.exit(1), 20);
    default:
      return reply(msg.id, { result: { tools: [tool("save_memo")] } });
  }
});
