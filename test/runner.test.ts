import assert from "node:assert/strict";
import { test } from "node:test";
import type { Provider, ToolCallResponse } from "../src/providers/index.js";
import { runTasks } from "../src/runner.js";
import { makeTask } from "./helpers.js";

function provider(selectTool: Provider["selectTool"], extra: Partial<Provider> = {}): Provider {
  return { name: "fake", model: "fake", selectTool, complete: async () => "", ...extra };
}

/** Grades one call to the right tool; returns the mismatch messages. */
async function mismatches(expected: Record<string, unknown>, actual: Record<string, unknown>): Promise<string[]> {
  const task = makeTask("a", expected as Record<string, string>);
  const [result] = await runTasks([task], [], provider(async () => ({ toolName: "a", arguments: actual })));
  assert.equal(result.paramsCorrect, result.paramMismatches.length === 0);
  return result.paramMismatches;
}

test("strings: case, spacing and close paraphrases pass, other values fail", async () => {
  assert.deepEqual(await mismatches({ q: "Pricing Update" }, { q: " pricing update " }), []);
  assert.deepEqual(
    await mismatches({ q: "database ORM usage examples" }, { q: "Prisma database usage examples" }),
    []
  );
  assert.deepEqual(await mismatches({ q: "pricing update" }, { q: "holiday plan" }), [
    'q: got "holiday plan", expected "pricing update"',
  ]);
  assert.equal((await mismatches({ q: "pricing update" }, { q: "" })).length, 1);
});

test("numbers and booleans must be equal; extra arguments are ignored", async () => {
  assert.deepEqual(await mismatches({ n: 12, on: true }, { n: 12, on: true, other: 1 }), []);
  assert.deepEqual(await mismatches({ n: 12 }, { n: 120 }), ["n: got 120, expected 12"]);
  assert.equal((await mismatches({ on: true }, { on: false })).length, 1);
});

test("a missing argument is reported as missing", async () => {
  assert.deepEqual(await mismatches({ n: 12 }, {}), ["n: missing (expected 12)"]);
});

test("parameters are not checked when the wrong tool was called", async () => {
  const [result] = await runTasks(
    [makeTask("a", { n: 1 })],
    [],
    provider(async () => ({ toolName: "b", arguments: { n: 1 } }))
  );
  assert.equal(result.selectionCorrect, false);
  assert.equal(result.paramsCorrect, false);
  assert.deepEqual(result.paramMismatches, []);
});

test("one failing call is recorded as a provider error and the rest still run", async () => {
  const progress: number[] = [];
  const results = await runTasks(
    [makeTask("a"), makeTask("bad"), makeTask("c")],
    [],
    provider(async (request) => {
      if (request.includes("bad")) throw new Error("rate limited");
      return { toolName: request.replace("request for ", ""), arguments: {} };
    }),
    2,
    (done) => progress.push(done)
  );
  assert.deepEqual(results.map((r) => r.calledTool), ["a", null, "c"]);
  assert.deepEqual(results.map((r) => r.providerError), [undefined, "rate limited", undefined]);
  assert.deepEqual(progress, [1, 2, 3]);
});

test("batches keep task order, and a failed batch only affects its own tasks", async () => {
  const names = ["a", "b", "c", "d", "e"];
  const sizes: number[] = [];
  const batched = provider(async () => null, {
    batchSize: 2,
    selectToolBatch: async (requests): Promise<Array<ToolCallResponse | null>> => {
      sizes.push(requests.length);
      if (requests[0].endsWith("c")) throw new Error("batch failed");
      return requests.map((r) => ({ toolName: r.replace("request for ", ""), arguments: {} }));
    },
  });
  const results = await runTasks(names.map((n) => makeTask(n)), [], batched, 2);
  assert.deepEqual(sizes.sort(), [1, 2, 2]);
  assert.deepEqual(results.map((r) => r.calledTool), ["a", "b", null, null, "e"]);
  assert.deepEqual(results.map((r) => !!r.providerError), [false, false, true, true, false]);
});

test("an empty task set gives no results", async () => {
  assert.deepEqual(await runTasks([], [], provider(async () => null)), []);
});

test("lists and objects are compared by content", async () => {
  assert.deepEqual(await mismatches({ tags: ["Bug", "ui"] }, { tags: ["bug", "ui"] }), []);
  assert.deepEqual(await mismatches({ range: { from: 1 } }, { range: { from: 1, to: 9 } }), []);
  assert.equal((await mismatches({ range: { from: 1 } }, { range: { from: 2 } })).length, 1);
  assert.equal((await mismatches({ range: { from: 1 } }, { range: null })).length, 1);
  assert.equal((await mismatches({ tags: ["bug", "ui"] }, { tags: ["bug"] })).length, 1);
});
