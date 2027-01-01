import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { ClaudeCodeProvider } from "../src/providers/claude-code.js";
import { makeTool, stubClaude } from "./helpers.js";

const tools = [makeTool("a"), makeTool("files.read")];

/** A provider whose `claude` is a stub running `body`. PATH holds nothing else. */
function stubbed(t: TestContext, body: string): ClaudeCodeProvider {
  const before = process.env.PATH;
  process.env.PATH = stubClaude(t, body);
  t.after(() => {
    process.env.PATH = before;
  });
  return new ClaudeCodeProvider("some-model", 1);
}

const init = (status = "connected") => ({ type: "system", subtype: "init", mcp_servers: [{ name: "tools", status }] });
const message = (id: string, content: object[], model = "some-model", usage = {}) => ({
  type: "assistant",
  message: { id, model, content, usage },
});
const done = { type: "result", subtype: "success", result: "ok" };
const use = (name: string, input = {}) => ({ type: "tool_use", name: `mcp__tools__${name}`, input });
/** A run that prints these events and then ends well, unless the last event is a result. */
const printing = (t: TestContext, ...events: object[]) => {
  if ((events.at(-1) as { type?: string })?.type !== "result") events.push(done);
  return stubbed(
    t,
    `process.stdin.resume().on("end", () => process.stdout.write(${JSON.stringify(events.map((e) => JSON.stringify(e)).join("\n"))}));`
  );
};

test("every call of a reply counts, also when the CLI prints them one by one", async (t) => {
  const provider = printing(
    t,
    init(),
    message("m1", [{ type: "text", text: "Let me look." }], "some-model", { input_tokens: 2, cache_creation_input_tokens: 30, cache_read_input_tokens: 400 }),
    message("m1", [use("a", { x: 1 })]),
    message("m1", [use("files_read")]),
    message("m2", [use("a", { later: true })]),
    { type: "result", is_error: true, subtype: "error_max_turns" }
  );
  const first = [
    { name: "a", args: { x: 1 } },
    { name: "files.read", args: {} }, // the original name, which the API would refuse
  ];
  assert.deepEqual(await provider.ask("r", tools, "files.read"), { steps: [first], inputTokens: 432 });
  assert.deepEqual((await provider.ask("r", tools, "b")).steps, [first, [{ name: "a", args: { later: true } }]]);
});

test("an answer without a tool is a reply with no calls", async (t) => {
  const provider = printing(t, init(), message("m1", [{ type: "text", text: "Hi" }], "some-model", { input_tokens: 12 }));
  assert.deepEqual(await provider.ask("r", tools), { steps: [], inputTokens: 12 });
});

test("failures are errors, never the model's choice", async (t) => {
  const limit = message("m1", [{ type: "text", text: "You've hit your limit" }], "<synthetic>");
  await assert.rejects(printing(t, init(), limit).ask("r", tools), /hit your limit/);
  const late = [init(), message("m1", [use("a")]), { ...limit, message: { ...limit.message, id: "m2" } }];
  await assert.rejects(printing(t, ...late).ask("r", tools, "b"), /hit your limit/, "a limit halfway through");
  const text = message("m1", [{ type: "text", text: "I have no tools" }]);
  await assert.rejects(printing(t, init("failed"), text).ask("r", tools), /recorder did not start/);
  await assert.rejects(printing(t, init()).ask("r", tools), /gave no full reply/);
  await assert.rejects(stubbed(t, 'console.error("boom"); process.exit(1);').ask("r", tools), /gave no full reply: boom/);
});

test("a run that breaks off after a wrong call is a failure, not a wrong pick", async (t) => {
  const overloaded = { type: "result", is_error: true, subtype: "error_during_execution", result: "529 overloaded" };
  const call = message("m1", [use("a")]);
  await assert.rejects(printing(t, init(), call, overloaded).ask("r", tools, "b"), /529 overloaded/);
  await assert.rejects(stubbed(t, `process.stdout.write(${JSON.stringify(JSON.stringify(call))})`).ask("r", tools, "b"), /no full reply/);
  assert.equal((await printing(t, init(), call, overloaded).ask("r", tools, "a")).steps.length, 1, "the right call was already made");
});

test("a short failure is retried", async (t) => {
  const provider = stubbed(
    t,
    `const fs = require("node:fs"), seen = __filename + ".seen";
    if (!fs.existsSync(seen)) { fs.writeFileSync(seen, ""); process.exit(1); }
    process.stdout.write(${JSON.stringify([message("m1", [use("a")]), done].map((e) => JSON.stringify(e)).join("\n"))});`
  );
  assert.deepEqual((await provider.ask("r", tools)).steps, [[{ name: "a", args: {} }]]);
});

test("the client is cut off from the user's own setup and starts in an empty folder", async (t) => {
  const provider = stubbed(
    t,
    `const fs = require("node:fs"); const args = process.argv.slice(2);
    const config = JSON.parse(fs.readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8"));
    const report = { args, server: config.mcpServers.tools.args.at(-2), files: fs.readdirSync(".").sort(), env: Object.keys(process.env), prompt: fs.readFileSync(0, "utf8") };
    process.stdout.write(JSON.stringify({ type: "assistant", message: { id: "m", model: "x",
      content: [{ type: "tool_use", name: "mcp__tools__a", input: report }] } }) + ${JSON.stringify(`\n${JSON.stringify(done)}`)});`
  );
  for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_EFFORT", "CLAUDE_CONFIG_DIR"]) {
    const before = process.env[name];
    process.env[name] = "x";
    t.after(() => (before === undefined ? delete process.env[name] : (process.env[name] = before)));
  }
  const { args, server, files, env, prompt } = (await provider.ask("the request", tools)).steps[0][0].args as {
    args: string[]; server: string; files: string[]; env: string[]; prompt: string;
  };
  for (const [flag, value] of [["--tools", ""], ["--setting-sources", ""], ["--model", "some-model"], ["--max-turns", "5"]]) {
    assert.equal(args[args.indexOf(flag) + 1], value, flag);
  }
  for (const flag of ["--strict-mcp-config", "--no-session-persistence"]) assert.ok(args.includes(flag), flag);
  assert.equal(server, "__recorder");
  assert.deepEqual(files, ["mcp-0.json", "tools-0.json"]);
  assert.equal(prompt, "the request");
  assert.ok(env.includes("CLAUDE_CONFIG_DIR"), "needed to stay signed in");
  assert.ok(!env.includes("ANTHROPIC_API_KEY"), "it would be billed instead of the subscription");
  assert.ok(!env.includes("CLAUDE_EFFORT"), "it changes the result");
});

test("complete returns the text, and a failed run is an error", async (t) => {
  assert.equal(await printing(t, { type: "result", result: "caf\u00e9" }).complete("x"), "caf\u00e9");
  await assert.rejects(printing(t, { type: "result", is_error: true, result: "no credit" }).complete("x"), /no credit/);
  await assert.rejects(stubbed(t, 'process.stdout.write("oops")').complete("x"), /no readable reply: oops/);
});

test("the client is stopped once the right tool was called and the next reply begins", async (t) => {
  const events = [message("m1", [use("a")]), message("m2", [use("a")])].map((e) => JSON.stringify(e)).join("\n");
  const provider = stubbed(t, `process.stdout.write(${JSON.stringify(`${events}\n`)}); setTimeout(() => {}, 20_000);`);
  const started = Date.now();
  assert.equal((await provider.ask("r", tools, "a")).steps.length, 1);
  assert.ok(Date.now() - started < 5_000);
});

test("a missing claude CLI fails at once with a hint", async (t) => {
  const provider = printing(t);
  process.env.PATH = "/nonexistent";
  await assert.rejects(provider.complete("x"), /Could not run the claude CLI .*installed and logged in/);
});

test("a CLI that exits without reading a large prompt does not crash toolscore", async (t) => {
  const provider = stubbed(t, `process.stdout.write('{"type":"result","result":"done"}'); process.exit(0);`);
  assert.equal(await provider.complete("x".repeat(5_000_000)), "done");
});
