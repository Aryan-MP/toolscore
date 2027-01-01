import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildTaskSet } from "../src/taskgen/generate.js";
import { loadTaskSet, readTaskFile, saveTaskSet } from "../src/taskgen/store.js";
import { fixtureServer, makeTask, makeTool, runCli, tempDir } from "./helpers.js";

test("cached tasks are found only for the same toolset, generator and task count", (t) => {
  const before = process.cwd();
  process.chdir(tempDir(t));
  t.after(() => process.chdir(before));
  const tools = [makeTool("a")];
  const set = buildTaskSet(tools, "anthropic/x", [makeTask("a")]);
  saveTaskSet(set, 4);
  assert.deepEqual(loadTaskSet(tools, "anthropic/x", 4), set);
  assert.equal(loadTaskSet(tools, "anthropic/y", 4), null);
  assert.equal(loadTaskSet([makeTool("b")], "anthropic/x", 4), null);
  assert.equal(loadTaskSet(tools, "anthropic/x", 8), null);
});

test("CLI: a different --tasks-per-tool is not answered from the cache", async (t) => {
  const cwd = tempDir(t);
  const args = ["scan", "--json", "--provider", "mock", "--stdio", fixtureServer("ok"), "--tasks-per-tool"];
  for (const count of [2, 5]) {
    const { stdout } = await runCli([...args, String(count)], cwd);
    assert.equal(JSON.parse(stdout).taskCount, count);
  }
});

test("CLI: a corrupt cache file is rebuilt", async (t) => {
  const cwd = tempDir(t);
  const args = ["scan", "--json", "--provider", "mock", "--stdio", fixtureServer("ok")];
  await runCli(args, cwd);
  const [name] = readdirSync(join(cwd, ".toolscore"));
  const file = join(cwd, ".toolscore", name);
  const { tasks, ...withoutTasks } = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(tasks.length, 6);
  for (const content of ['{"version": 1, "tas', "", "null", JSON.stringify(withoutTasks), JSON.stringify({ ...withoutTasks, tasks: [null] })]) {
    writeFileSync(file, content);
    const result = await runCli(args, cwd);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).taskCount, 6);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).tasks.length, 6);
  }
});

test("a task file with a mistake is refused, with the reason", (t) => {
  const file = join(tempDir(t), "tasks.json");
  const task = makeTask("a");
  const cases: Array<[unknown, RegExp]> = [
    [{ tasks: [] }, /holds no tasks/],
    [null, /holds no tasks/],
    [{ tasks: [{ expectedTool: "a" }] }, /needs an "id"/],
    [{ tasks: [task, task] }, /two tasks have the id "t"/],
    [{ tasks: [makeTask("gone")] }, /expects the tool "gone", which the server does not have/],
  ];
  for (const [content, message] of cases) {
    writeFileSync(file, JSON.stringify(content));
    assert.throws(() => readTaskFile(file, [makeTool("a")]), message);
  }
  assert.throws(() => readTaskFile(`${file}.missing`, []), /Cannot read task file/);
  writeFileSync(file, JSON.stringify({ tasks: [{ id: "1", request: "r", expectedTool: "a" }] }));
  assert.deepEqual(readTaskFile(file, [makeTool("a")]).tasks[0].expectedParams, {});
});
