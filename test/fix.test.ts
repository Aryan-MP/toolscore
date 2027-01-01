import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRewrites, problemTools, proposeRewrites, splitTasks } from "../src/fix.js";
import { fakeProvider, fixtureServer, makeResult, makeTask, makeTool, runCli, scanOf, stubClaude, tempDir } from "./helpers.js";

const tools = [makeTool("a", "old a"), makeTool("b", "old b"), makeTool("c", "old c")];
const writing = (reply: string, seen: string[] = []) =>
  fakeProvider(async () => ({ steps: [] }), {
    complete: async (prompt) => {
      seen.push(prompt);
      return reply;
    },
  });

test("the writer and the test never share a task, and both halves cover every tool", () => {
  const tasks = ["a", "b"].flatMap((tool) => [1, 2, 3, 4].map((i) => makeTask(tool, {}, `${tool}${i}`)));
  const { practice, heldOut } = splitTasks(tasks);
  assert.deepEqual(practice.map((t) => t.id), ["a1", "a3", "b1", "b3"]);
  assert.deepEqual(heldOut.map((t) => t.id), ["a2", "a4", "b2", "b4"]);
});

test("problem tools: both sides of an overlap or mix-up, and tools that were never called", () => {
  assert.deepEqual(problemTools(scanOf([makeResult("a", [["a", "b"]])])).sort(), ["a", "b"]);
  assert.deepEqual(problemTools(scanOf([makeResult("a", [["b"]])])).sort(), ["a", "b"]);
  assert.deepEqual(problemTools(scanOf([makeResult("c", [[]])])), ["c"]);
  assert.deepEqual(problemTools(scanOf([makeResult("a", [["a"], "error"])])), []);
});

test("applyRewrites changes only the named tools and leaves the input alone", () => {
  const patched = applyRewrites(tools, [{ tool: "b", before: "old b", after: "new b" }]);
  assert.deepEqual(patched.map((t) => t.description), ["old a", "new b", "old c"]);
  assert.equal(tools[1].description, "old b");
});

test("only real changes to problem tools become rewrites, and errors are not shown as evidence", async () => {
  const seen: string[] = [];
  const reply = 'Here you go: {"a": "new a", "b": "old b", "c": "not a target", "ghost": "x"}';
  const scan = scanOf([makeResult("a", [["a", "b"]], "1"), makeResult("c", ["error"], "2")]);
  assert.deepEqual(await proposeRewrites(scan, tools, writing(reply, seen)), [
    { tool: "a", before: "old a", after: "new a" },
  ]);
  assert.match(seen[0], /needs a; the model called a, b/);
  assert.doesNotMatch(seen[0], /needs c/);
});

test("the writer is not asked when nothing went wrong, and nonsense from it is an error", async () => {
  const seen: string[] = [];
  assert.deepEqual(await proposeRewrites(scanOf([makeResult("a", [["a"]])]), tools, writing("{}", seen)), []);
  assert.deepEqual(seen, []);
  for (const reply of ["no json", '{"a": "cut" and then}']) {
    await assert.rejects(proposeRewrites(scanOf([makeResult("a", [["b"]])]), tools, writing(reply)), {
      message: "Rewrite proposal was not valid JSON.",
    });
  }
});

/**
 * Stub `claude`: writes tasks and descriptions, and as the model under test runs `onAsk`,
 * where `description` is what the tool list says at that moment.
 */
const stubModel = (onAsk: string) => `
const fs = require("node:fs");
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, "utf8");
const say = (value) => process.stdout.write(JSON.stringify(value));
const result = (value) => say({ type: "result", result: JSON.stringify(value) });
const call = (names) => say({ type: "assistant", message: { id: "m", model: "x", content: names.map((n) => ({ type: "tool_use", name: "mcp__tools__" + n, input: { title: "x" } })) } });
if (prompt.includes("generating evaluation tasks")) {
  result(Array.from({ length: 16 }, (_, i) => ({ request: "keep this for later, number " + i, expectedParams: { title: "x" } })));
} else if (prompt.includes("improving the tool descriptions")) {
  fs.writeFileSync(__filename + ".prompt", prompt);
  result({ save_memo: "Stores a memo" });
} else if (!args.includes("--mcp-config")) {
  call([]);
} else {
  const config = JSON.parse(fs.readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8"));
  const [{ description }] = JSON.parse(fs.readFileSync(config.mcpServers.tools.args.at(-1), "utf8"));
  ${onAsk}
}`;
const fixArgs = ["fix", "--json", "--provider", "claude-code", "--tasks-per-tool", "16", "--stdio", fixtureServer("ok")];

test("CLI: fix is judged on tasks the writer has not seen", async (t) => {
  const PATH = stubClaude(t, stubModel('call(description === "Stores a memo" ? ["save_memo"] : ["save_memo", "save_memo"]);'));
  const result = await runCli(fixArgs, tempDir(t), { PATH });
  assert.equal(result.code, 0, result.stderr);
  const { comparison, rewrites, practice, before, after } = JSON.parse(result.stdout);
  assert.deepEqual(rewrites, [{ tool: "save_memo", before: "Handles save_memo", after: "Stores a memo" }]);
  assert.equal(comparison.tasks, 8);
  assert.deepEqual([comparison.cleanBefore, comparison.cleanAfter, comparison.verdict], [0, 1, "better"]);
  assert.deepEqual([comparison.callsBefore, comparison.callsAfter], [2, 1]);
  const ids = (scan: typeof before) => scan.results.map((r: { task: { id: string } }) => r.task.id);
  assert.deepEqual(ids(before), ids(after));
  assert.deepEqual(ids(practice).filter((id: string) => ids(after).includes(id)), []);
});

test("CLI: a rewrite that makes things worse exits 1", async (t) => {
  // In the practice round number 0 fails, which starts a rewrite. After it everything fails.
  const PATH = stubClaude(
    t,
    stubModel('call(description === "Stores a memo" || prompt.endsWith("number 0") ? ["save_memo", "save_memo"] : ["save_memo"]);')
  );
  const result = await runCli(fixArgs, tempDir(t), { PATH });
  assert.equal(result.code, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).comparison.verdict, "worse");
});

test("CLI: fix stops with exit 2 when the provider fails, before and after the rewrite", async (t) => {
  for (const after of [false, true]) {
    const body = stubModel('call(["save_memo", "save_memo"]);').replace(
      after ? "result({ save_memo" : "result(Array",
      after ? "fs.unlinkSync(__filename); result({ save_memo" : "fs.unlinkSync(__filename); result(Array"
    );
    const result = await runCli(fixArgs, tempDir(t), { PATH: stubClaude(t, body) });
    assert.equal(result.code, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /8 attempts failed at the provider.*Could not run the claude CLI/);
  }
});

test("CLI: one task per tool is not enough for fix", async (t) => {
  const PATH = stubClaude(t, stubModel("").replace("length: 16", "length: 1"));
  const result = await runCli(fixArgs, tempDir(t), { PATH });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /at least 2 tasks per tool/);
});
