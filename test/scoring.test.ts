import assert from "node:assert/strict";
import { test } from "node:test";
import { grade, scoreResults } from "../src/scoring.js";
import { makeResult } from "./helpers.js";

const meta = { server: "s", provider: "p", model: "m", toolCount: 2 };
const params = { title: "x" };

test("grade boundaries", () => {
  const lowest: Array<[number, string, string]> = [
    [93, "A", "A-"],
    [90, "A-", "B+"],
    [87, "B+", "B"],
    [83, "B", "B-"],
    [80, "B-", "C+"],
    [77, "C+", "C"],
    [73, "C", "C-"],
    [70, "C-", "D"],
    [60, "D", "F"],
  ];
  for (const [score, at, below] of lowest) {
    assert.equal(grade(score), at, `${score}`);
    assert.equal(grade(score - 1), below, `${score - 1}`);
  }
  assert.equal(grade(100), "A");
  assert.equal(grade(0), "F");
});

test("selection counts 60% and parameters 40%", () => {
  const scan = scoreResults(
    [
      makeResult("a", "a", { params, paramsCorrect: true }),
      makeResult("a", "a", { params, paramsCorrect: false }),
      makeResult("b", "b", { params, paramsCorrect: false }),
      makeResult("b", "a", { params }),
    ],
    meta
  );
  assert.equal(scan.selectionAccuracy, 0.75);
  assert.equal(scan.parameterAccuracy, 1 / 3);
  assert.equal(scan.score, 58); // 0.75 * 60 + 0.333 * 40
  assert.equal(scan.grade, "F");
});

test("correct picks of tools without parameters can still score 100", () => {
  const scan = scoreResults([makeResult("a", "a")], meta);
  assert.equal(scan.parameterAccuracy, 1);
  assert.equal(scan.score, 100);
});

test("an empty result list scores 0 and F", () => {
  const scan = scoreResults([], meta);
  assert.equal(scan.taskCount, 0);
  assert.equal(scan.selectionAccuracy, 0);
  assert.equal(scan.score, 0);
  assert.equal(scan.grade, "F");
});

test("provider errors are counted but not graded", () => {
  const scan = scoreResults(
    [makeResult("a", "a"), makeResult("b", null, { providerError: "timeout" })],
    meta
  );
  assert.equal(scan.errorCount, 1);
  assert.equal(scan.noCallCount, 0);
  assert.equal(scan.selectionAccuracy, 1);
  assert.equal(scan.score, 100);
});

test("confusion pairs are counted, directed and sorted; no-calls are separate", () => {
  const scan = scoreResults(
    [makeResult("b", "a"), makeResult("a", "b"), makeResult("a", "b"), makeResult("a", null)],
    meta
  );
  assert.deepEqual(scan.confusionPairs, [
    { expected: "a", actual: "b", count: 2 },
    { expected: "b", actual: "a", count: 1 },
  ]);
  assert.equal(scan.noCallCount, 1);
});

test("zero correct selections earn no parameter points", () => {
  const scan = scoreResults([makeResult("a", "b", { params }), makeResult("b", null, { params })], meta);
  assert.equal(scan.parameterAccuracy, 0);
  assert.equal(scan.score, 0);
  const onlyErrors = scoreResults([makeResult("a", null, { providerError: "down" })], meta);
  assert.equal(onlyErrors.score, 0);
});
