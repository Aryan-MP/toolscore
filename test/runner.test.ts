import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, runTasks } from "../src/runner.js";
import { fakeProvider, makeTask, makeTool } from "./helpers.js";

/** Judges one call to the right tool and returns the mismatch messages. */
function mismatches(expected: Record<string, unknown>, actual: Record<string, unknown>): string[] {
  const attempt = judge(makeTask("a", expected), { steps: [[{ name: "a", args: actual }]] }, []);
  assert.equal(attempt.argsCorrect, attempt.argMismatches.length === 0);
  return attempt.argMismatches;
}

test("outcomes: one right call is exact, more calls are extra, no right call is wrong", () => {
  const outcome = (...names: string[]) =>
    judge(makeTask("a"), { steps: [names.map((name) => ({ name, args: {} }))] }, []).outcome;
  assert.equal(outcome("a"), "exact");
  assert.equal(outcome("a", "b"), "extra");
  assert.equal(outcome("b", "a"), "extra", "the order of parallel calls does not matter");
  assert.equal(outcome("a", "a"), "extra", "the same tool twice is also one call too many");
  assert.equal(outcome("b"), "wrong");
  assert.equal(outcome("b", "c"), "wrong");
  assert.equal(outcome(), "none");
});

test("looking first is careful before a change, and needless before a read", () => {
  const look = { ...makeTool("look"), annotations: { readOnlyHint: true } };
  const list = { ...makeTool("list"), annotations: { readOnlyHint: true } };
  const tools = [look, list, makeTool("remove"), makeTool("move")];
  const outcome = (goal: string, ...steps: string[][]) =>
    judge(makeTask(goal), { steps: steps.map((s) => s.map((name) => ({ name, args: {} }))) }, tools).outcome;
  assert.equal(outcome("remove", ["look"], ["remove"]), "careful");
  assert.equal(outcome("remove", ["look", "list"], ["list"], ["remove"]), "careful");
  assert.equal(outcome("look", ["list"], ["look"]), "extra", "a read needs no look first");
  assert.equal(outcome("remove", ["move"], ["remove"]), "extra", "a change is never just looking");
  assert.equal(outcome("remove", ["look"], ["remove", "move"]), "extra");
  assert.equal(outcome("remove", ["look", "remove"]), "extra", "a look at the same moment informs nothing");
  assert.equal(outcome("remove", ["look"], ["list"]), "unfinished", "it only looked, and mixed nothing up");
  assert.equal(outcome("remove", ["look"], ["move"]), "wrong");
  assert.equal(outcome("look", ["list"]), "wrong");
});

test("values are judged on the best call to the right tool, and not at all without one", () => {
  const task = makeTask("a", { n: 1 });
  const calls = [{ name: "a", args: { n: 2 } }, { name: "a", args: { n: 1 } }];
  assert.equal(judge(task, { steps: [calls] }, []).argsCorrect, true);
  assert.equal(judge(task, { steps: [[{ name: "b", args: { n: 1 } }]] }, []).argsCorrect, null);
  assert.equal(judge(makeTask("a"), { steps: [[{ name: "a", args: {} }]] }, []).argsCorrect, null);
});

test("strings: case, spacing and close paraphrases pass, other values fail", async () => {
  assert.deepEqual(mismatches({ q: "Pricing Update" }, { q: " pricing update " }), []);
  assert.deepEqual(
    mismatches({ q: "database ORM usage examples" }, { q: "Prisma database usage examples" }),
    []
  );
  assert.deepEqual(mismatches({ q: "pricing update" }, { q: "holiday plan" }), [
    'q: got "holiday plan", expected "pricing update"',
  ]);
  assert.equal((mismatches({ q: "pricing update" }, { q: "" })).length, 1);
});

test("numbers and booleans must be equal; extra arguments are ignored", async () => {
  assert.deepEqual(mismatches({ n: 12, on: true }, { n: 12, on: true, other: 1 }), []);
  assert.deepEqual(mismatches({ n: 12 }, { n: 120 }), ["n: got 120, expected 12"]);
  assert.equal((mismatches({ on: true }, { on: false })).length, 1);
});

test("a missing argument is reported as missing", async () => {
  assert.deepEqual(mismatches({ n: 12 }, {}), ["n: missing (expected 12)"]);
});

test("ids, codes and dates must be right to the last character", () => {
  for (const [expected, actual] of [
    ["INV-1234", "INV-123"],
    ["INV-123", "INV-1234"],
    ["ann@example.com", "joann@example.com"],
    ["2027-01-15", "2027-01-16"],
    ["/var/log/app", "/var/log"],
    ["refund for order 5512 please", "refund for order 5513 please"],
  ]) {
    assert.equal(mismatches({ v: expected }, { v: actual }).length, 1, `${expected} / ${actual}`);
  }
  for (const actual of ["/home/me/src/app.ts", "~/src/app.ts"]) {
    assert.deepEqual(mismatches({ v: "src/app.ts" }, { v: actual }), [], "the full path to the same file");
  }
  assert.equal(mismatches({ v: "app.ts" }, { v: "/home/me/my-app.ts" }).length, 1);
  assert.deepEqual(mismatches({ v: "INV-1234" }, { v: "inv-1234" }), []);
  assert.deepEqual(mismatches({ v: "error E-4072" }, { v: "thermostat error E-4072 fix" }), []);
});

test("one failing call is recorded as an error and the rest still run", async () => {
  const progress: number[] = [];
  const results = await runTasks(
    [makeTask("a"), makeTask("bad"), makeTask("c")],
    [],
    fakeProvider(async (request) => {
      if (request.includes("bad")) throw new Error("rate limited");
      return { steps: [[{ name: request.replace("request for ", ""), args: {} }]] };
    }),
    1,
    (done) => progress.push(done)
  );
  assert.deepEqual(results.map((r) => r.attempts[0].outcome), ["exact", "error", "exact"]);
  assert.deepEqual(results.map((r) => r.attempts[0].error), [undefined, "rate limited", undefined]);
  assert.deepEqual(progress, [1, 2, 3]);
});

test("repeats: every task gets its own attempts, and the limit on parallel requests holds", async () => {
  let running = 0;
  let peak = 0;
  const provider = fakeProvider(async (request) => {
    peak = Math.max(peak, ++running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return { steps: [[{ name: request.replace("request for ", ""), args: {} }]] };
  });
  const results = await runTasks([makeTask("a"), makeTask("b")], [], provider, 3);
  assert.deepEqual(results.map((r) => r.attempts.map((a) => a.calls[0].name)), [["a", "a", "a"], ["b", "b", "b"]]);
  assert.equal(peak, 2);
  assert.deepEqual(await runTasks([], [], provider), []);
});

test("lists and objects are compared by content", async () => {
  assert.deepEqual(mismatches({ tags: ["Bug", "ui"] }, { tags: ["bug", "ui"] }), []);
  assert.deepEqual(mismatches({ range: { from: 1 } }, { range: { from: 1, to: 9 } }), []);
  assert.equal((mismatches({ range: { from: 1 } }, { range: { from: 2 } })).length, 1);
  assert.equal((mismatches({ range: { from: 1 } }, { range: null })).length, 1);
  assert.equal((mismatches({ tags: ["bug", "ui"] }, { tags: ["bug"] })).length, 1);
});
