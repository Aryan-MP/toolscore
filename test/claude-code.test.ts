import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { ClaudeCodeProvider } from "../src/providers/claude-code.js";
import { makeTool, stubClaude } from "./helpers.js";

const tools = [makeTool("a"), makeTool("b")];

/** A provider whose `claude` is a stub running `body`. PATH holds nothing else. */
function stubbed(t: TestContext, body: string, model?: string): ClaudeCodeProvider {
  const before = process.env.PATH;
  process.env.PATH = stubClaude(t, body);
  t.after(() => {
    process.env.PATH = before;
  });
  return new ClaudeCodeProvider(model);
}
const printing = (t: TestContext, reply: string) =>
  stubbed(t, `process.stdin.resume().on("end", () => process.stdout.write(${JSON.stringify(reply)}));`);

test("single reply: JSON is found inside prose and code fences", async (t) => {
  const provider = printing(t, 'Sure!\n```json\n{"tool": "a", "arguments": {"x": 1}}\n```');
  assert.deepEqual(await provider.selectTool("r", tools), { toolName: "a", arguments: { x: 1 } });
});

test("single reply: nothing usable counts as no call", async (t) => {
  for (const reply of ["", "I cannot do that", '{"tool": "a", "argum', '{"tool": "a", }', '{"tool": null}']) {
    assert.equal(await printing(t, reply).selectTool("r", tools), null, reply);
  }
});

test("batch reply: placed by index; unknown indexes and missing items are ignored", async (t) => {
  const reply = '[{"index": 2, "tool": "b"}, {"index": 0, "tool": "a", "arguments": {"x": 1}}, {"index": 9, "tool": "a"}]';
  assert.deepEqual(await printing(t, reply).selectToolBatch(["p", "q", "r"], tools), [
    { toolName: "a", arguments: { x: 1 } },
    null,
    { toolName: "b", arguments: {} },
  ]);
});

test("batch reply: truncated or non-JSON output gives no calls", async (t) => {
  for (const reply of ['[{"index": 0, "tool": "a"}, {"ind', "no idea", "[oops]"]) {
    assert.deepEqual(await printing(t, reply).selectToolBatch(["p", "q"], tools), [null, null], reply);
  }
});

test("the prompt goes to stdin and the model to --model", async (t) => {
  const provider = stubbed(
    t,
    `let p = ""; process.stdin.on("data", (d) => (p += d)).on("end", () =>
      process.stdout.write(JSON.stringify({ args: process.argv.slice(2), p })));`,
    "some-model"
  );
  assert.deepEqual(JSON.parse(await provider.complete("hello")), {
    args: ["-p", "--output-format", "text", "--model", "some-model"],
    p: "hello",
  });
});

test("a missing claude CLI fails at once with a hint", async (t) => {
  const provider = printing(t, "");
  process.env.PATH = "/nonexistent";
  await assert.rejects(provider.complete("x"), /Could not run the claude CLI .*installed and logged in/);
});
