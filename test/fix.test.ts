import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRewrites, problemTools, proposeRewrites } from "../src/fix.js";
import { scoreResults } from "../src/scoring.js";
import type { TaskResult } from "../src/types.js";
import { makeResult, makeTool } from "./helpers.js";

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
