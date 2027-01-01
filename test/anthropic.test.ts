import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { withSafeNames } from "../src/providers/provider.js";
import { makeTool } from "./helpers.js";

/** A provider that talks to a local stand-in for the Claude API. */
async function against(t: TestContext, reply: object, seen: Array<Record<string, any>> = []): Promise<AnthropicProvider> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      seen.push(JSON.parse(body));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const before = { key: process.env.ANTHROPIC_API_KEY, url: process.env.ANTHROPIC_BASE_URL };
  process.env.ANTHROPIC_API_KEY = "test";
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => {
    server.close();
    for (const [name, value] of [["ANTHROPIC_API_KEY", before.key], ["ANTHROPIC_BASE_URL", before.url]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  return new AnthropicProvider("some-model");
}

const message = (content: object[], stop_reason = "tool_use") => ({
  id: "m", type: "message", role: "assistant", model: "some-model", content, stop_reason,
  usage: { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: 1 },
});

test("all parallel calls are kept, under their original names", async (t) => {
  const seen: Array<Record<string, any>> = [];
  const provider = await against(
    t,
    message([
      { type: "text", text: "Looking." },
      { type: "tool_use", id: "1", name: "a", input: { x: 1 } },
      { type: "tool_use", id: "2", name: "files_read", input: {} },
    ]),
    seen
  );
  assert.deepEqual(await provider.ask("hello", [makeTool("a"), makeTool("files.read")], "files.read"), {
    steps: [[{ name: "a", args: { x: 1 } }, { name: "files.read", args: {} }]],
    inputTokens: 105,
  });
  assert.deepEqual(seen[0].tools.map((tool: any) => [tool.name, tool.cache_control]), [
    ["a", undefined],
    ["files_read", { type: "ephemeral" }],
  ]);
  assert.equal(seen[0].tool_choice, undefined, "the model must stay free to choose");
});

test("the model may go on for five steps, and stops at the right tool", async (t) => {
  const seen: Array<Record<string, any>> = [];
  const provider = await against(t, message([{ type: "tool_use", id: "1", name: "a", input: {} }]), seen);
  assert.equal((await provider.ask("hello", [makeTool("a"), makeTool("b")], "b")).steps.length, 5);
  assert.equal(seen.length, 5);
  const [request, call, result] = seen[1].messages;
  assert.equal(request.content, "hello");
  assert.equal(call.content[0].id, result.content[0].tool_use_id);
  assert.match(result.content[0].content, /did not run/);
  assert.equal((await provider.ask("hello", [makeTool("a")], "a")).steps.length, 1);
  assert.equal(seen.length, 6);
});

test("a reply that was cut off is an error, not a choice", async (t) => {
  await assert.rejects((await against(t, message([], "max_tokens"))).ask("hello", []), /ended early \(max_tokens\)/);
  await assert.rejects((await against(t, message([], "refusal"))).ask("hello", []), /ended early \(refusal\)/);
});

test("names the API refuses are changed, and two tools never end up with one name", () => {
  const { tools, original } = withSafeNames([makeTool("a.b"), makeTool("a/b"), makeTool("a_b")]);
  assert.deepEqual(tools.map((tool) => tool.name), ["a_b", "a_b_2", "a_b_3"]);
  assert.deepEqual(tools.map((tool) => original(tool.name)), ["a.b", "a/b", "a_b"]);
});
