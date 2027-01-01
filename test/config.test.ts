import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { configPath, loadConfig, saveConfig } from "../src/config.js";
import { fixtureServer, runCli, tempDir } from "./helpers.js";

test("no config file means no defaults; a saved config is read back", (t) => {
  const cwd = tempDir(t);
  assert.deepEqual(loadConfig(cwd), {});
  const config = { stdio: "node server.js", provider: "mock", tasksPerTool: "2" };
  assert.equal(saveConfig(config, cwd), configPath(cwd));
  assert.deepEqual(loadConfig(cwd), config);
});

test("CLI: config gives the defaults and flags override them", async (t) => {
  const cwd = tempDir(t);
  saveConfig({ stdio: fixtureServer("ok"), provider: "mock", tasksPerTool: "2" }, cwd);
  const fromConfig = await runCli(["scan", "--json"], cwd);
  assert.equal(JSON.parse(fromConfig.stdout).taskCount, 2);
  const overridden = await runCli(["scan", "--json", "--tasks-per-tool", "3", "--regenerate"], cwd);
  assert.equal(JSON.parse(overridden.stdout).taskCount, 3);
});

test("a broken config file is an error that names the file, not a silent fallback", async (t) => {
  const cwd = tempDir(t);
  for (const content of ['{"provider": "mock"', "null", "[]", '"text"', '{"stdio": 5}']) {
    writeFileSync(configPath(cwd), content);
    assert.throws(() => loadConfig(cwd), /\.toolscorerc\.json/, content);
  }
  const result = await runCli(["scan", "--json", "--stdio", fixtureServer("ok")], cwd);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /\.toolscorerc\.json/);
  assert.deepEqual(readdirSync(cwd), [".toolscorerc.json"]);
});
