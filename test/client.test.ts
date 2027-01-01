import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { listTools } from "../src/mcp/client.js";
import { fixtureServer, processGone, runCli, tempDir } from "./helpers.js";

test("a server that hangs: timeout error, and the process is killed", async (t) => {
  const pidFile = join(tempDir(t), "pid");
  const started = Date.now();
  await assert.rejects(
    listTools({ stdio: fixtureServer("hang", pidFile) }, 500),
    /Could not get the tool list from .*timed out/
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
    assert.ok(result.stderr.includes(`Could not get the tool list from ${command}: `), result.stderr);
  }
});

test("all pages of the tool list are read", async () => {
  const tools = await listTools({ stdio: fixtureServer("paged") });
  assert.deepEqual(tools.map((tool) => tool.name), ["first_tool", "second_tool"]);
});

test("double quotes inside an argument are removed, as a shell would", async () => {
  // An unknown mode would make the fixture list one tool.
  const command = fixtureServer("no-tools").replace(/no-tools$/, 'no-"tools"');
  assert.deepEqual(await listTools({ stdio: command }), []);
});

test("a remote server: the tool list is read over HTTP, with the headers of the user", async (t) => {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      if (req.headers.authorization !== "Bearer secret") return res.writeHead(403).end();
      const { id, method, params } = JSON.parse(body || "{}");
      if (id === undefined) return res.writeHead(202).end();
      const result =
        method === "initialize"
          ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "f", version: "1" } }
          : method === "tools/list"
            ? { tools: [{ name: "remote_tool", inputSchema: { type: "object" } }] }
            : undefined;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, ...(result ? { result } : { error: { code: -32601, message: "no" } }) }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const http = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const tools = await listTools({ http, headers: { Authorization: "Bearer secret" } });
  assert.deepEqual(tools.map((tool) => [tool.name, tool.description]), [["remote_tool", ""]]);
  await assert.rejects(listTools({ http }), /Could not get the tool list from http/);
  await assert.rejects(listTools({ http: "not a url" }), /needs a full address/);
});
