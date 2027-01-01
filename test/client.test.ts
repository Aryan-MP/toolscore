import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { connectStdio } from "../src/mcp/client.js";
import { fixtureServer, processGone, runCli, tempDir } from "./helpers.js";

test("a server that hangs: timeout error, and the process is killed", async (t) => {
  const pidFile = join(tempDir(t), "pid");
  const started = Date.now();
  await assert.rejects(
    connectStdio(fixtureServer("hang", pidFile), 500),
    /Could not get the tool list from MCP server .*timed out/
  );
  assert.ok(Date.now() - started < 10_000);
  assert.ok(await processGone(pidFile), "server process is still running");
});

test("CLI: a server that fails tools/list and ignores SIGTERM is not left behind", async (t) => {
  const cwd = tempDir(t);
  const pidFile = join(cwd, "pid");
  const args = ["scan", "--json", "--provider", "mock", "--stdio", fixtureServer("list-error", pidFile)];
  const started = Date.now();
  const result = await runCli(args, cwd);
  // runCli waits for stderr to close, and a leftover server would hold it open for 30 seconds.
  assert.ok(Date.now() - started < 15_000, "the server outlived the CLI");
  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /fixture list failure/);
  assert.ok(await processGone(pidFile), "server process is still running");
});

test("CLI: servers that cannot start or exit early give an error that names the command", async (t) => {
  const cwd = tempDir(t);
  for (const command of [fixtureServer("crash"), fixtureServer("exit-before-list"), "no-such-command-here"]) {
    const result = await runCli(["scan", "--json", "--provider", "mock", "--stdio", command], cwd);
    assert.equal(result.code, 2, command);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`Could not get the tool list from MCP server ${command}: `), result.stderr);
  }
});

test("all pages of the tool list are read", async () => {
  const conn = await connectStdio(fixtureServer("paged"));
  await conn.close();
  assert.deepEqual(conn.tools.map((tool) => tool.name), ["first_tool", "second_tool"]);
});

test("double quotes inside an argument are removed, as a shell would", async () => {
  // An unknown mode would make the fixture list one tool.
  const command = fixtureServer("no-tools").replace(/no-tools$/, 'no-"tools"');
  const conn = await connectStdio(command);
  await conn.close();
  assert.deepEqual(conn.tools, []);
});
