import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { STUB_RESULT } from "../src/providers/provider.js";
import { makeTool, tempDir } from "./helpers.js";

test("the recorder shows the same tools and does nothing when they are called", async (t) => {
  const file = join(tempDir(t), "tools.json");
  const tools = [makeTool("delete_everything", "Deletes it all", { really: { type: "boolean" } })];
  writeFileSync(file, JSON.stringify(tools));
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--import", import.meta.resolve("tsx"), cli, "__recorder", file],
    })
  );
  t.after(() => client.close());
  assert.deepEqual((await client.listTools()).tools, tools);
  const result = await client.callTool({ name: "delete_everything", arguments: { really: true } });
  assert.deepEqual(result.content, [{ type: "text", text: STUB_RESULT }]);
});
