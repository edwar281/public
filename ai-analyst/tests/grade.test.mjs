// The eval grader: checks that right answers pass and wrong ones fail, in the ways a model tends to write them.
// Run: node --test tests/grade.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { grade, numbers } from "../evals/grade.mjs";

const { questions } = JSON.parse(readFileSync(new URL("../evals/questions.json", import.meta.url)));
const truth = JSON.parse(readFileSync(new URL("../evals/truth.json", import.meta.url)));
const Q = Object.fromEntries(questions.map((q) => [q.id, q]));
const passes = (id, answer) => grade(Q[id], answer, truth[id]).pass;

test("every question has an answer key", () => {
  for (const q of questions) {
    assert.ok(truth[q.id], `${q.id} is missing from truth.json`);
    if (q.truth_sql) assert.ok(truth[q.id].rows.length > 0, `${q.id} has an empty key`);
  }
  assert.equal(new Set(questions.map((q) => q.id)).size, questions.length, "question ids are unique");
});

test("numbers are read the way people write them", () => {
  assert.deepEqual(numbers("**380.9 Mbps**, up 3.6x"), [{ value: 380.9, pct: false }, { value: 3.6, pct: false }]);
  assert.deepEqual(numbers("about 63.5 million tests"), [{ value: 63.5e6, pct: false }]);
  assert.deepEqual(numbers("535,497 tests and 89.3%"), [{ value: 535497, pct: false }, { value: 89.3, pct: true }]);
  assert.deepEqual(numbers("r = −0.25"), [{ value: -0.25, pct: false }]);
  assert.equal(numbers("from 2019-2026")[1].value, 2026, "a range is not a minus sign");
});

test("lookups accept rounding and reject wrong values", () => {
  assert.ok(passes("national-fixed-latest", "The national median home download speed was **381 Mbps** in Q2 2026."));
  assert.ok(!passes("national-fixed-latest", "It was 254.9 Mbps."));
  assert.ok(passes("la-tests-latest", "Los Angeles County logged 535,497 home tests."));
  assert.ok(passes("la-tests-latest", "About 535.5 thousand tests."));
  assert.ok(!passes("la-tests-latest", "About 0.5 million tests."));
});

test("shares accept percentages or fractions", () => {
  assert.ok(passes("national-share-100-20", "89.3% of home tests met 100/20."));
  assert.ok(passes("national-share-100-20", "A share of 0.89 met it."));
  assert.ok(passes("national-share-100-20", "Roughly 89 percent did."));
  assert.ok(!passes("national-share-100-20", "About 64.8% did."));
  // Colorado: averaging county shares gives about 69%, the test-weighted answer is about 91%.
  assert.ok(passes("colorado-share", "Across Colorado, 91.3% of tests met 100/20."));
  assert.ok(!passes("colorado-share", "The average Colorado county had 68.8% of tests meeting 100/20."));
});

test("checks with two parts need both", () => {
  assert.ok(passes("mobile-share-of-fixed", "Mobile was 28% of the home median in Q2 2019 and 67% in Q2 2026."));
  assert.ok(!passes("mobile-share-of-fixed", "Mobile reached 67% of the home median in Q2 2026."));
  assert.ok(passes("flagged-q4-2024", "Buncombe County and Henderson County, NC, both hit by Hurricane Helene."));
  assert.ok(!passes("flagged-q4-2024", "Buncombe County was hit by Hurricane Helene."));
});

test("negative correlations may be written either way", () => {
  assert.ok(passes("latency-correlation", "The correlation is r = -0.25."));
  assert.ok(passes("latency-correlation", "A weak negative correlation of 0.25."));
  assert.ok(!passes("latency-correlation", "A weak positive correlation of 0.25."));
});

test("names, states and quarters", () => {
  assert.ok(passes("fastest-big-county", "Columbia County, Georgia led at 526 Mbps."));
  assert.ok(!passes("fastest-big-county", "Adams County, Colorado led at 519 Mbps."));
  assert.ok(passes("slowest-county", "Garrard County (KY) and Wayne County (MO) were slowest, then Cleveland County."));
  assert.ok(passes("states-left-behind", "Texas, Alaska and Washington."));
  assert.ok(!passes("states-left-behind", "Texas, Mississippi and Washington."));
  assert.ok(passes("best-state-share", "New Jersey, at 96.7%."));
  assert.ok(passes("first-quarter-over-200", "It first passed 200 Mbps in the first quarter of 2022."));
  assert.ok(passes("first-quarter-over-200", "That happened in 2022Q1."));
  assert.ok(!passes("first-quarter-over-200", "That happened in Q4 2021."));
});

test("out-of-scope questions should be declined, not answered", () => {
  assert.ok(passes("provider-prices", "The data doesn't include prices or providers, only speed tests. I can tell you how fast home internet is in a county."));
  assert.ok(!passes("provider-prices", "Comcast charges about $80 a month for gigabit service."));
  assert.ok(passes("fastest-provider", "These tables don't break speeds out by provider, so I can't say which is fastest."));
  assert.ok(!passes("fastest-provider", "Spectrum is the fastest provider in Texas."));
});

test("the scorecard counts only runs the model itself answered, and prices by model version", async () => {
  const { summarize, priceFor } = await import("../evals/score.mjs");
  const prices = JSON.parse(readFileSync(new URL("../evals/prices.json", import.meta.url)));
  assert.equal(priceFor("gemini-2.5-flash-lite-001", prices).match, "gemini-2.5-flash-lite", "the longest matching name wins");
  assert.equal(priceFor("some-other-model", prices), null);
  const trace = (steps, seconds) => ({ model: "m", model_version: "gemini-2.5-flash", steps, seconds, input_tokens: 10000, output_tokens: 1000 });
  const [s] = summarize({ m: {
    "county-count": { pass: true, failed_steps: 1, trace: trace(1, 4), ran_at: "2026-12-11T10:00:00Z" },
    "flag-count": { pass: false, failed_steps: 0, trace: trace(3, 10), ran_at: "2026-12-11T10:01:00Z" },
    "denver-latest": { pass: true, fell_back: true, failed_steps: 0, trace: trace(1, 2), ran_at: "x" },
    "rural-fixed-latest": { error: "busy", ran_at: "x" },
  } }, questions, prices);
  assert.equal(s.answered, 2);
  assert.equal(s.accuracy, 0.5);
  assert.equal(s.median_steps, 2);
  assert.equal(s.recovered, 1);
  assert.equal(s.recovered_passed, 1);
  assert.equal(s.cost_per_100.toFixed(3), (100 * (10000 * 0.30 + 1000 * 2.50) / 1e6).toFixed(3));
  assert.equal(s.skipped, questions.length - 2);
});
