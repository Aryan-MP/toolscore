import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEMO_SERVER, fixtureServer, runCli, tempDir } from "./helpers.js";

const demo = ["scan", "--stdio", DEMO_SERVER, "--provider", "mock", "--tasks-per-tool", "4"];

test("scan of the demo server: known numbers, clean JSON on stdout, exit 0", async (t) => {
  const cwd = tempDir(t);
  const first = await runCli([...demo, "--json"], cwd);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stderr, "");
  const scan = JSON.parse(first.stdout);
  assert.equal(scan.version, 2);
  assert.equal(scan.toolCount, 7);
  assert.equal(scan.taskCount, 28);
  assert.deepEqual(scan.outcomes, { exact: 24, careful: 0, extra: 0, unfinished: 0, wrong: 4, none: 0, error: 0 });
  assert.equal(scan.clean.rate, 24 / 28);
  assert.equal(scan.args.rate, 16 / 24);
  assert.deepEqual(scan.mixups, [{ expected: "search_kb", called: "search_docs", count: 4 }]);

  // The second run reuses the saved tasks, so the whole result is identical.
  assert.equal(readdirSync(join(cwd, ".toolscore")).length, 1);
  assert.equal((await runCli([...demo, "--json"], cwd)).stdout, first.stdout);
  const again = await runCli([...demo, "--json", "--regenerate"], cwd);
  assert.notEqual(JSON.parse(again.stdout).results[0].task.id, scan.results[0].task.id);
});

test("scan without --json prints the report", async (t) => {
  const { code, stdout } = await runCli(demo, tempDir(t));
  assert.equal(code, 0);
  assert.match(stdout, /Clean pick +86% +\(95% interval 69% to 94%\)/);
  assert.match(stdout, /search_kb → search_docs +×4/);
});

test("--min-clean turns a scan into a check: exit 1 below the limit", async (t) => {
  const cwd = tempDir(t);
  assert.equal((await runCli([...demo, "--min-clean", "85"], cwd)).code, 0);
  assert.equal((await runCli([...demo, "--min-clean", "90"], cwd)).code, 1);
});

test("compare reads two saved scans; a file that is not one is an error", async (t) => {
  const cwd = tempDir(t);
  const scan = JSON.parse((await runCli([...demo, "--json"], cwd)).stdout);
  writeFileSync(join(cwd, "a.json"), JSON.stringify(scan));
  for (const r of scan.results) Object.assign(r.attempts[0], { outcome: "exact" });
  writeFileSync(join(cwd, "b.json"), JSON.stringify(scan));
  const same = await runCli(["compare", "a.json", "b.json", "--json"], cwd);
  assert.equal(same.code, 0, same.stderr);
  // Four better out of 28 looks like progress, and could be luck.
  const { better, worse, p, verdict } = JSON.parse(same.stdout);
  assert.deepEqual([better, worse, p, verdict], [4, 0, 0.125, "no clear difference"]);
  for (const r of scan.results.slice(0, 20)) Object.assign(r.attempts[0], { outcome: "error" });
  writeFileSync(join(cwd, "failed.json"), JSON.stringify({ ...scan, outcomes: { ...scan.outcomes, error: 20 } }));
  const failed = await runCli(["compare", "a.json", "failed.json"], cwd);
  assert.equal(failed.code, 2, "a scan that mostly failed proves nothing");
  assert.match(failed.stderr, /Too many attempts failed in failed\.json/);
  writeFileSync(join(cwd, "old.json"), '{"grade": "A"}');
  for (const file of ["old.json", "missing.json"]) {
    const result = await runCli(["compare", "a.json", file], cwd);
    assert.equal(result.code, 2);
    assert.match(result.stderr, new RegExp(file));
  }
});

test("--tasks uses the tasks of a file, and --runs repeats them", async (t) => {
  const cwd = tempDir(t);
  await runCli(demo, cwd);
  const [name] = readdirSync(join(cwd, ".toolscore"));
  const set = JSON.parse(readFileSync(join(cwd, ".toolscore", name), "utf8"));
  writeFileSync(join(cwd, "mine.json"), JSON.stringify({ ...set, tasks: set.tasks.slice(0, 3) }));
  const { stdout } = await runCli([...demo, "--json", "--tasks", "mine.json", "--runs", "2"], cwd);
  const scan = JSON.parse(stdout);
  assert.deepEqual([scan.taskCount, scan.runs, scan.outcomes.exact, scan.clean.n], [3, 2, 6, 3]);
});

test("errors before the scan exit 2 and keep stdout empty", async (t) => {
  const cwd = tempDir(t);
  const ok = ["scan", "--json", "--provider", "mock", "--stdio", fixtureServer("ok")];
  const cases: Array<[string[], RegExp]> = [
    [["scan", "--json"], /No MCP server given/],
    [["scan", "--json", "--stdio", "x", "--http", "http://x"], /either --stdio or --http/],
    [["scan", "--json", "--stdio", "x", "--provider", "nope"], /Unknown provider "nope"/],
    [["scan", "--json", "--stdio", "x"], /ANTHROPIC_API_KEY is not set/],
    [["scan", "--json", "--provider", "mock", "--http", "http://x", "--header", "broken"], /--header must look like/],
    [["fix", "--json", "--stdio", "x", "--provider", "mock"], /needs a real model/],
    [["scan", "--json", "--provider", "mock", "--stdio", fixtureServer("no-tools")], /exposed no tools/],
    ...["abc", "0", "-1", "2.5", "4x"].map((v): [string[], RegExp] => [
      [...ok, `--tasks-per-tool=${v}`], /tasks-per-tool must be a whole number above 0/,
    ]),
    [[...ok, "--runs", "0"], /runs must be a whole number above 0/],
  ];
  await Promise.all(
    cases.map(async ([args, message]) => {
      const result = await runCli(args, cwd);
      assert.equal(result.code, 2, args.join(" "));
      assert.equal(result.stdout, "");
      assert.match(result.stderr, message);
    })
  );
});

test("usage errors exit 2, because 1 means below the limit; help and version exit 0", async (t) => {
  const cwd = tempDir(t);
  for (const args of [["scan", "--bogus"], ["nope"], ["scan", "--stdio"]]) {
    const result = await runCli(args, cwd);
    assert.equal(result.code, 2, args.join(" "));
    assert.match(result.stderr, /error: /);
  }
  const help = await runCli(["--help"], cwd);
  assert.equal(help.code, 0);
  assert.doesNotMatch(help.stdout, /__recorder/);
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal((await runCli(["--version"], cwd)).stdout.trim(), version);
});
