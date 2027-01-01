import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEMO_SERVER, fixtureServer, runCli, tempDir } from "./helpers.js";

test("scan of the demo server: known grade, clean JSON on stdout, exit 0", async (t) => {
  const cwd = tempDir(t);
  const args = ["scan", "--stdio", DEMO_SERVER, "--provider", "mock", "--json"];
  const first = await runCli(args, cwd);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stderr, "");
  const scan = JSON.parse(first.stdout);
  assert.equal(scan.toolCount, 7);
  assert.equal(scan.taskCount, 28);
  assert.equal(scan.selectionAccuracy, 24 / 28);
  assert.equal(scan.parameterAccuracy, 16 / 24);
  assert.equal(scan.score, 78);
  assert.equal(scan.grade, "C+");
  assert.deepEqual(scan.confusionPairs, [{ expected: "search_kb", actual: "search_docs", count: 4 }]);

  // The second run reuses the cached tasks, so the whole result is identical.
  assert.equal(readdirSync(join(cwd, ".toolscore")).length, 1);
  assert.equal((await runCli(args, cwd)).stdout, first.stdout);
  const again = await runCli([...args, "--regenerate"], cwd);
  assert.notEqual(JSON.parse(again.stdout).results[0].task.id, scan.results[0].task.id);
});

test("scan without --json prints the report", async (t) => {
  const { code, stdout } = await runCli(["scan", "--stdio", DEMO_SERVER, "--provider", "mock"], tempDir(t));
  assert.equal(code, 0);
  assert.match(stdout, /C\+ \(78\/100\)/);
  assert.match(stdout, /search_kb → search_docs/);
});

test("errors before the scan exit 2 and keep stdout empty", async (t) => {
  const cwd = tempDir(t);
  const cases: Array<[string[], RegExp]> = [
    [["scan", "--json"], /No MCP server command given/],
    [["scan", "--json", "--stdio", "x", "--provider", "nope"], /Unknown provider "nope"/],
    [["scan", "--json", "--stdio", "x"], /ANTHROPIC_API_KEY is not set/],
    [["fix", "--json", "--stdio", "x", "--provider", "mock"], /needs a real model/],
  ];
  for (const [args, message] of cases) {
    const result = await runCli(args, cwd);
    assert.equal(result.code, 2, args.join(" "));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, message);
  }
});

test("a server that lists no tools: clear error, exit 2", async (t) => {
  const args = ["scan", "--json", "--provider", "mock", "--stdio", fixtureServer("no-tools")];
  const result = await runCli(args, tempDir(t));
  assert.equal(result.code, 2);
  assert.match(result.stderr, /Server exposed no tools/);
});

test("a server that exits once its tools are listed does not stop the scan", async (t) => {
  const args = ["scan", "--json", "--provider", "mock", "--stdio", fixtureServer("exit-after-list")];
  const result = await runCli(args, tempDir(t));
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).grade, "A");
});

test("usage errors exit 2, because 1 means grade F; help and version exit 0", async (t) => {
  const cwd = tempDir(t);
  for (const args of [["scan", "--bogus"], ["nope"], ["scan", "--stdio"]]) {
    const result = await runCli(args, cwd);
    assert.equal(result.code, 2, args.join(" "));
    assert.match(result.stderr, /error: /);
  }
  assert.equal((await runCli(["--help"], cwd)).code, 0);
  const version = await runCli(["--version"], cwd);
  assert.equal(version.code, 0);
  assert.equal(version.stdout.trim(), "0.1.0");
});

test("--tasks-per-tool must be a whole number above 0", async (t) => {
  const cwd = tempDir(t);
  for (const value of ["abc", "0", "-1", "2.5", "4x"]) {
    const args = ["scan", "--json", "--provider", "mock", "--stdio", fixtureServer("ok"), `--tasks-per-tool=${value}`];
    const result = await runCli(args, cwd);
    assert.equal(result.code, 2, value);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /tasks-per-tool must be a whole number above 0/);
  }
});
