import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutSecrets } from "../src/secrets.js";
import { usableParams } from "../src/taskgen/generate.js";
import { fixtureServer, makeTool, runCli, tempDir } from "./helpers.js";

test("secrets in a command or address are hidden, the rest stays readable", () => {
  for (const [target, shown] of [
    ["node server.js --api-key=S3CRET --port 80", "node server.js --api-key=*** --port 80"],
    ['npx srv --token "S3 CRET" /data', "npx srv --token *** /data"],
    ["env GITHUB_TOKEN=S3CRET node s.js", "env GITHUB_TOKEN=*** node s.js"],
    ['npx remote --header "Authorization: Bearer S3CRET"', "npx remote --header ***"],
    ["https://me:S3CRET@example.com/mcp?key=S3CRET#x", "https://***@example.com/mcp?***"],
    ["node s.js sk-ant-S3CRET", "node s.js sk-***"],
    ["npx -y tokenizer-server --verbose", "npx -y tokenizer-server --verbose"],
  ]) {
    assert.equal(withoutSecrets(target), shown);
  }
});

test("CLI: no secret reaches the output", async (t) => {
  const cwd = tempDir(t);
  const scan = await runCli(["scan", "--json", "--provider", "mock", "--stdio", `${fixtureServer("ok")} --api-key=S3CRET`], cwd);
  assert.equal(scan.code, 0, scan.stderr);
  const header = ["scan", "--provider", "mock", "--http", "http://127.0.0.1:1/mcp?key=S3CRET", "--header"];
  const refused = await runCli([...header, "Authorization: Bearer S3CRET\nx"], cwd);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /The header "Authorization" has a name or value/);
  const offline = await runCli([...header, "X-Key: S3CRET"], cwd);
  assert.equal(offline.code, 2);
  for (const { stdout, stderr } of [scan, refused, offline]) assert.doesNotMatch(stdout + stderr, /S3CRET/);
});

test("expected values that no correct call could have are dropped", () => {
  const tool = makeTool("a", "", { q: { type: "string" }, n: { type: "integer" }, list: { type: "array" }, any: {} });
  const params = { q: "x", n: "3", list: '["a"]', any: { x: 1 }, unknown: "v" };
  assert.deepEqual(usableParams(tool, params), { q: "x", any: { x: 1 } });
  assert.deepEqual(usableParams(tool, { q: null }), {});
  assert.deepEqual(usableParams(tool, "nonsense"), {});
});
