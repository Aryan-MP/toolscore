import assert from "node:assert/strict";
import { test } from "node:test";
import { MockProvider } from "../src/providers/mock.js";
import { generateTemplate, generateWithLlm, toolsetHash } from "../src/taskgen/generate.js";
import { findConfusablePairs } from "../src/taskgen/similarity.js";
import { fakeProvider, makeTool } from "./helpers.js";

const docs = makeTool("search_docs", "Search for documents and information", { query: { type: "string" } });
const kb = makeTool("search_kb", "Search the knowledge base for information", { query: { type: "string" } });
const weather = makeTool("forecast", "Rain tomorrow", { days: { type: "integer" } });

test("similar tools are paired, unrelated tools are not", () => {
  const pairs = findConfusablePairs([docs, weather, kb]);
  assert.deepEqual(pairs.map((p) => [p.a, p.b]), [["search_docs", "search_kb"]]);
  // {search, docs, for, documents, and, information} and {search, the, knowledge, base, for, information}
  assert.equal(pairs[0].similarity, 3 / 9);
});

test("pairs are sorted by similarity and limited to topN", () => {
  const twin = makeTool("search_docs", "Search for documents and information");
  const pairs = findConfusablePairs([kb, docs, twin], 1);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].similarity, 1);
});

test("tools with no usable words are never paired", () => {
  assert.deepEqual(findConfusablePairs([makeTool("a"), makeTool("b")]), []);
});

test("lexical baseline picks the tool with most shared words and lifts arguments", async () => {
  const mock = new MockProvider();
  const tools = [weather, docs, kb];
  assert.deepEqual((await mock.ask('look in the knowledge base for "sso setup"', tools)).steps, [
    [{ name: "search_kb", args: { query: "sso setup" } }],
  ]);
  assert.deepEqual((await mock.ask("rain in the next 3 days", tools)).steps, [[{ name: "forecast", args: { days: 3 } }]]);
});

test("lexical baseline calls nothing when no words overlap, and the first tool wins a tie", async () => {
  const mock = new MockProvider();
  assert.deepEqual((await mock.ask("please book a flight", [docs, kb])).steps, []);
  assert.equal((await mock.ask("search", [kb, docs])).steps[0][0].name, "search_kb");
});

test("toolset hash ignores tool order but not content", () => {
  assert.equal(toolsetHash([docs, kb]), toolsetHash([kb, docs]));
  assert.notEqual(toolsetHash([docs, kb]), toolsetHash([docs, { ...kb, description: "changed" }]));
});

test("template tasks carry their labels in the request text", () => {
  const tasks = generateTemplate([docs, weather], 3);
  assert.deepEqual(tasks.map((t) => t.expectedTool), [
    ...Array(3).fill("search_docs"),
    ...Array(3).fill("forecast"),
  ]);
  for (const task of tasks) {
    for (const value of Object.values(task.expectedParams)) assert.ok(task.request.includes(String(value)));
  }
});

const generator = (reply: (prompt: string) => string) =>
  fakeProvider(async () => ({ steps: [] }), { complete: async (p) => reply(p) });

test("generated tasks: half of a confusable tool's budget is adversarial", async () => {
  const { tasks, failedBatches } = await generateWithLlm(
    [docs, kb, weather],
    generator(() => 'Sure:\n[{"request": "a long enough request", "expectedParams": {"query": "x"}}]'),
    4
  );
  assert.equal(failedBatches, 0);
  assert.deepEqual(
    tasks.map((t) => [t.expectedTool, t.adversarialAgainst]),
    [
      ["search_docs", undefined],
      ["search_docs", "search_kb"],
      ["search_kb", undefined],
      ["search_kb", "search_docs"],
      ["forecast", undefined],
    ]
  );
});

test("an unreadable or failed generation reply is counted, not fatal", async (t) => {
  t.mock.method(console, "error", () => {});
  const broken = ["no json here", '[{"request": "cut of', null];
  let call = 0;
  const { tasks, failedBatches } = await generateWithLlm(
    [weather, makeTool("b"), makeTool("c")],
    generator(() => {
      const reply = broken[call++];
      if (reply === null) throw new Error("provider down");
      return reply;
    }),
    1
  );
  assert.deepEqual(tasks, []);
  assert.equal(failedBatches, 3);
});

test("unusable items in a generation reply are skipped", async () => {
  const reply = '[null, 7, {"request": "short"}, {"request": "a long enough request"}]';
  const { tasks } = await generateWithLlm([weather], generator(() => reply), 1);
  assert.deepEqual(tasks.map((t) => [t.request, t.expectedParams]), [["a long enough request", {}]]);
});

test("no request is written for a deprecated tool, because avoiding it is right", async () => {
  const old = makeTool("old_search", "DEPRECATED: use search_docs instead.");
  assert.deepEqual([...new Set(generateTemplate([old, docs], 2).map((t) => t.expectedTool))], ["search_docs"]);
  const writer = fakeProvider(async () => ({ steps: [] }), {
    complete: async () => JSON.stringify([{ request: "find the signed contract", expectedParams: {} }]),
  });
  const { tasks } = await generateWithLlm([old, docs], writer, 1);
  assert.deepEqual(tasks.map((t) => t.expectedTool), ["search_docs"]);
});
