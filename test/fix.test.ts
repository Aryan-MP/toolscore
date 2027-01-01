import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRewrites, problemTools, proposeRewrites } from "../src/fix.js";
import { scoreResults } from "../src/scoring.js";
import type { TaskResult } from "../src/types.js";
import { fixtureServer, makeResult, makeTool, runCli, stubClaude, tempDir } from "./helpers.js";

const tools = [makeTool("a", "old a"), makeTool("b", "old b"), makeTool("c", "old c")];
const scanOf = (results: TaskResult[]) =>
  scoreResults(results, { server: "s", provider: "p", model: "m", toolCount: tools.length });
const replying = (reply: string, seen: string[] = []) => ({
  name: "fake",
  model: "fake",
  selectTool: async () => null,
  complete: async (prompt: string) => {
    seen.push(prompt);
    return reply;
  },
});

test("problem tools: both sides of a mix-up, and tools that were never called", () => {
  const scan = scanOf([makeResult("a", "b"), makeResult("c", null)]);
  assert.deepEqual(problemTools(scan).sort(), ["a", "b", "c"]);
  assert.deepEqual(problemTools(scanOf([makeResult("a", "a")])), []);
});

test("applyRewrites changes only the named tools and leaves the input alone", () => {
  const patched = applyRewrites(tools, [{ tool: "b", before: "old b", after: "new b" }]);
  assert.deepEqual(patched.map((t) => t.description), ["old a", "new b", "old c"]);
  assert.deepEqual(patched[1].inputSchema, tools[1].inputSchema);
  assert.equal(tools[1].description, "old b");
});

test("only real changes to problem tools become rewrites", async () => {
  const reply = 'Here you go: {"a": "new a", "b": "old b", "c": "not a target", "ghost": "x"}';
  const rewrites = await proposeRewrites(scanOf([makeResult("a", "b")]), tools, replying(reply));
  assert.deepEqual(rewrites, [{ tool: "a", before: "old a", after: "new a" }]);
});

test("no model call is made when nothing failed", async () => {
  const seen: string[] = [];
  assert.deepEqual(await proposeRewrites(scanOf([makeResult("a", "a")]), tools, replying("{}", seen)), []);
  assert.deepEqual(seen, []);
});

test("a provider error does not make a tool a problem tool", async () => {
  const seen: string[] = [];
  const scan = scanOf([makeResult("a", "b"), makeResult("c", null, { providerError: "timeout" })]);
  assert.deepEqual(problemTools(scan), ["a", "b"]);
  await proposeRewrites(scan, tools, replying("{}", seen));
  assert.doesNotMatch(seen[0], /expected c, got no call/);
});

test("an unreadable rewrite proposal gives a clear error", async () => {
  const scan = scanOf([makeResult("a", "b")]);
  for (const reply of ["no json", '{"a": "cut" and then}']) {
    await assert.rejects(proposeRewrites(scan, tools, replying(reply)), {
      message: "Rewrite proposal was not valid JSON.",
    });
  }
});

/** Stub model for `fix`: answers by the kind of prompt it gets. */
const stubModel = (onBatch: string) => `
const fs = require("node:fs");
const prompt = fs.readFileSync(0, "utf8");
const say = (value) => process.stdout.write(JSON.stringify(value));
if (prompt.includes("generating evaluation tasks")) {
  say([{ request: "keep this for later please", expectedParams: { title: "x" } }]);
} else if (prompt.includes("fixing an MCP server")) {
  say({ save_memo: "Stores a memo" });
} else { ${onBatch} }`;
const fixArgs = [
  "fix", "--json", "--provider", "claude-code", "--tasks-per-tool", "1", "--stdio", fixtureServer("ok"),
];

test("CLI: fix rewrites the description, runs the same tasks again and reports the gain", async (t) => {
  const PATH = stubClaude(
    t,
    stubModel(`say([{ index: 0, tool: prompt.includes("Stores a memo") ? "save_memo" : null, arguments: { title: "x" } }]);`)
  );
  const result = await runCli(fixArgs, tempDir(t), { PATH });
  assert.equal(result.code, 0, result.stderr);
  const { before, after, rewrites } = JSON.parse(result.stdout);
  assert.equal(before.score, 0);
  assert.equal(after.score, 100);
  assert.deepEqual(after.results[0].task, before.results[0].task);
  assert.deepEqual(rewrites, [{ tool: "save_memo", before: "Handles save_memo", after: "Stores a memo" }]);
});

test("CLI: fix stops with exit 2 when the provider fails during the baseline", async (t) => {
  // The stub deletes itself after generating the tasks, so the next call cannot start it.
  const PATH = stubClaude(t, `${stubModel("")}\nfs.unlinkSync(__filename);`);
  const result = await runCli(fixArgs, tempDir(t), { PATH });
  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /1\/1 tasks failed with a provider error.*Could not run the claude CLI/);
});

test("CLI: fix exits 2 when the provider fails while verifying the rewrites", async (t) => {
  const model = stubModel("say([{ index: 0, tool: null }]);");
  const PATH = stubClaude(t, `${model}\nif (prompt.includes("fixing an MCP server")) fs.unlinkSync(__filename);`);
  const result = await runCli(fixArgs, tempDir(t), { PATH });
  assert.equal(result.code, 2, result.stderr);
  assert.equal(JSON.parse(result.stdout).after.errorCount, 1);
});
