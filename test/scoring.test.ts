import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "../src/compare.js";
import { isUnreliable } from "../src/scoring.js";
import { signTest, wilson } from "../src/stats.js";
import { makeResult, scanOf } from "./helpers.js";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.0005, `${a} is not ${b}`);

test("Wilson interval: known values, and honest at 100%", () => {
  const half = wilson(0.5, 10); // textbook case
  near(half.low, 0.2366);
  near(half.high, 0.7634);
  const perfect = wilson(1, 28);
  near(perfect.low, 0.8794); // 28 of 28 does not prove 100%
  assert.equal(perfect.high, 1);
  assert.deepEqual(wilson(0, 0), { rate: 0, low: 0, high: 1, n: 0 });
});

test("sign test: known values", () => {
  near(signTest(5, 0), 0.0625); // five of five is not yet enough
  near(signTest(6, 0), 0.03125);
  near(signTest(8, 2), 0.109375);
  assert.equal(signTest(8, 2), signTest(2, 8));
  assert.equal(signTest(3, 3), 1);
  assert.equal(signTest(0, 0), 1);
});

test("a scan separates the right tool, extra calls, wrong tools, no call and errors", () => {
  const scan = scanOf([
    makeResult("a", [["a"]], "1"),
    makeResult("a", [["a", "b"]], "2"),
    makeResult("b", [["c"]], "3"),
    makeResult("b", [[]], "4"),
    makeResult("c", ["error"], "5"),
  ]);
  assert.deepEqual(scan.outcomes, { exact: 1, careful: 0, extra: 1, unfinished: 0, wrong: 1, none: 1, error: 1 });
  assert.equal(scan.clean.rate, 0.25);
  assert.equal(scan.found.rate, 0.5);
  assert.equal(scan.clean.n, 4, "a failed task is no evidence");
  assert.equal(scan.callsPerTask, 1);
  assert.deepEqual(scan.overlaps, [{ expected: "a", called: "b", count: 1 }]);
  assert.deepEqual(scan.mixups, [{ expected: "b", called: "c", count: 1 }]);
});

test("the same tool called twice shows up as an overlap with itself", () => {
  const scan = scanOf([makeResult("a", [["a", "a"]], "1"), makeResult("a", [["b", "a", "b"]], "2")]);
  assert.deepEqual(scan.overlaps, [{ expected: "a", called: "a", count: 1 }, { expected: "a", called: "b", count: 1 }]);
});

test("repeats do not count as more evidence, and every task weighs the same", () => {
  const once = scanOf([makeResult("a", [["a"]], "1"), makeResult("b", [["a"]], "2")]);
  const often = scanOf([
    makeResult("a", Array(10).fill(["a"]), "1"),
    makeResult("b", [["a"], ...Array(9).fill("error")], "2"),
  ]);
  assert.deepEqual(often.clean, once.clean);
});

test("a scan is unreliable from 15% errors on, and when it is empty", () => {
  const scan = (errors: number) =>
    scanOf([makeResult("a", [...Array(20 - errors).fill(["a"]), ...Array(errors).fill("error")])]);
  assert.equal(isUnreliable(scan(2)), false);
  assert.equal(isUnreliable(scan(3)), true);
  assert.equal(isUnreliable(scanOf([])), true);
});

test("compare: task by task, with a verdict only when luck is unlikely", () => {
  const ids = ["1", "2", "3", "4", "5", "6", "7"];
  const before = scanOf(ids.map((id) => makeResult("a", [id === "7" ? ["a"] : ["a", "b"]], id)));
  const after = (fixed: number) =>
    scanOf(ids.map((id, i) => makeResult("a", [i < fixed || id === "7" ? ["a"] : ["a", "b"]], id)));

  const six = compare(before, after(6));
  assert.deepEqual([six.better, six.worse, six.verdict], [6, 0, "better"]);
  assert.equal(six.callsBefore, 13 / 7);
  assert.equal(six.callsAfter, 1);
  assert.equal(compare(before, after(5)).verdict, "no clear difference");
  assert.equal(compare(after(6), before).verdict, "worse");
});

test("compare: only tasks that are valid and the same on both sides count", () => {
  const before = scanOf([makeResult("a", [["a"]], "1"), makeResult("a", ["error"], "2"), makeResult("a", [["a"]], "3")]);
  const after = scanOf([makeResult("a", [["a"]], "1"), makeResult("a", [["a"]], "2"), makeResult("b", [["b"]], "3")]);
  assert.equal(compare(before, after).tasks, 1);
  assert.throws(() => compare(before, scanOf([makeResult("a", [["a"]], "9")])), /share no tasks/);
});
