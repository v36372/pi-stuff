import assert from "node:assert/strict";
import { test } from "node:test";
import { answering, fakeDecider } from "@osolmaz/switch/testing";
import { MemoryCache } from "../src/cache.ts";
import { runPipeline, type PipelineResult } from "../src/pipeline.ts";
import { DEFAULT_SETTINGS } from "../src/settings.ts";
import { bundledTree } from "../src/tree-config.ts";
import type { Completer } from "../src/rewrite.ts";
import type { Decider, DecisionRequest } from "@osolmaz/switch";

function scripted(choices: readonly string[], confidence = 0.9): Decider {
  let i = 0;
  return fakeDecider((request: DecisionRequest) => {
    const question = request.decisionQuestions.route;
    const labels = question?.type === "choice" ? Object.keys(question.criteria) : [];
    const choice = choices[i++] ?? labels[0] ?? "skip";
    const policy = answering(confidence, () => choice);
    const result = policy(request, i);
    const answer = result.decisionAnswers.route;
    if (answer?.type === "choice") {
      return {
        ...result,
        decisionAnswers: {
          route: { ...answer, confidence, probabilities: { [choice]: confidence } },
        },
      };
    }
    return result;
  });
}

const completer: Completer = {
  complete: async (prompt) => {
    const original = prompt.split("## Original prompt\n\n")[1] ?? "rewritten";
    return `<improved-prompt>\nGoal: ${original.trim()}\nSuccess: the change works and tests cover it.\n</improved-prompt>`;
  },
};

const settings = { ...DEFAULT_SETTINGS, timeoutMs: 2000 };

test("pipeline skips acknowledgements before calling a classifier", async () => {
  let called = 0;
  const decider = fakeDecider((request) => {
    called += 1;
    return answering(0.9)(request, called);
  });
  const result = await runPipeline("ok", { tree: bundledTree(), settings, decider, completer });
  assert.equal(result.kind, "skip");
  if (result.kind === "skip") assert.equal(result.reason, "acknowledgement");
  assert.equal(called, 0);
});

test("pipeline strips the bypass prefix and skips rewriting", async () => {
  const result = await runPipeline("~ send this now", {
    tree: bundledTree(),
    settings,
    decider: scripted(["coding", "implement"]),
    completer,
  });
  assert.equal(result.kind, "skip");
  if (result.kind === "skip") {
    assert.equal(result.reason, "bypass prefix");
    assert.equal(result.original, "send this now");
  }
});

test("pipeline rewrites an implementation prompt for review", async () => {
  const result = await runPipeline("add a dark mode toggle", {
    tree: bundledTree(),
    settings,
    decider: scripted(["coding", "implement"]),
    completer,
  });
  assert.equal(result.kind, "review");
  if (result.kind === "review") {
    assert.equal(result.route.leaf, "implement");
    assert.match(result.improved, /dark mode toggle/);
    assert.notEqual(result.improved, result.original);
  }
});

test("pipeline skips when classifier confidence is below the threshold", async () => {
  const result = await runPipeline("add a dark mode toggle", {
    tree: bundledTree(),
    settings: { ...settings, minConfidence: 0.8 },
    decider: scripted(["coding", "implement"], 0.2),
    completer,
  });
  assert.equal(result.kind, "skip");
  if (result.kind === "skip") assert.match(result.reason, /low confidence/);
});

test("pipeline falls back to the original on timeout", async () => {
  const hanging: Decider = {
    model: "hang/hang",
    window: 1000,
    charsPerToken: 3,
    decide: () => new Promise(() => {}),
  };
  const result = await runPipeline("add a dark mode toggle", {
    tree: bundledTree(),
    settings: { ...settings, timeoutMs: 40 },
    decider: hanging,
    completer,
  });
  assert.equal(result.kind, "skip");
  if (result.kind === "skip") assert.equal(result.reason, "timeout");
});

test("pipeline caches a review so the second call does not hit the decider", async () => {
  const decider = scripted(["coding", "implement"]);
  const cache = new MemoryCache<PipelineResult>();
  const deps = { tree: bundledTree(), settings, decider, completer, cache };
  const first = await runPipeline("add a dark mode toggle", deps);
  const second = await runPipeline("add a dark mode toggle", deps);
  assert.equal(first.kind, "review");
  assert.equal(second.kind, "review");
  assert.equal((decider as ReturnType<typeof fakeDecider>).requests.length, 2);
});
