import assert from "node:assert/strict";
import { test } from "node:test";
import { answering, fakeDecider } from "@osolmaz/switch/testing";
import { bundledTree } from "../src/tree-config.ts";
import { routePrompt } from "../src/tree.ts";
import { heuristicDecider } from "../src/heuristic-decider.ts";

function scripted(choices: readonly string[]) {
  let i = 0;
  return fakeDecider((request) => {
    const question = request.decisionQuestions.route;
    const labels = question?.type === "choice" ? Object.keys(question.criteria) : [];
    const choice = choices[i++] ?? labels[0] ?? "skip";
    return answering(0.9, () => choice)(request, i);
  });
}

test("the tree routes coding → implement to the implement rewrite leaf", async () => {
  const routed = await routePrompt(bundledTree(), "add a dark mode toggle", scripted(["coding", "implement"]));
  assert.equal(routed.ended, "done");
  assert.deepEqual([...routed.path], ["coding", "implement"]);
  assert.equal(routed.leaf, "implement");
  assert.equal(routed.action, "rewrite");
  assert.equal(routed.strategy, "implement");
  assert.ok(routed.confidence >= 0.8);
});

test("the tree routes skip at the root and does not ask a second question", async () => {
  const decider = scripted(["skip"]);
  const routed = await routePrompt(bundledTree(), "ok", decider);
  assert.equal(routed.leaf, "skip");
  assert.equal(routed.action, "skip");
  assert.equal(routed.steps, 1);
  assert.equal(decider.requests.length, 1);
});

test("debug, explain, and plan leaves each pick their specialised strategy", async () => {
  const tree = bundledTree();
  const debug = await routePrompt(tree, "the login form 500s", scripted(["coding", "debug"]));
  assert.equal(debug.strategy, "debug");
  const explain = await routePrompt(tree, "how does auth work?", scripted(["question", "explain"]));
  assert.equal(explain.strategy, "explain");
  const plan = await routePrompt(tree, "how should we roll this out?", scripted(["planning", "plan"]));
  assert.equal(plan.strategy, "plan");
});

test("the heuristic decider sends a failing login prompt down the debug leaf", async () => {
  const routed = await routePrompt(bundledTree(), "fix the login crash on empty password", heuristicDecider());
  assert.equal(routed.ended, "done");
  assert.equal(routed.leaf, "debug");
  assert.equal(routed.action, "rewrite");
});

test("a failed classifier run reports an error instead of inventing a leaf", async () => {
  const decider = fakeDecider(() => ({
    decisionAnswers: {},
    api: "fake",
    provider: "fake",
    model: "decider",
    stopReason: "error",
    errorMessage: "nope",
    timestamp: 0,
    tooLong: false,
    milliseconds: 1,
  }));
  const routed = await routePrompt(bundledTree(), "add tests", decider);
  assert.equal(routed.ended, "failed");
  assert.equal(routed.error, "nope");
});
