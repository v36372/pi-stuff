import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRewritePrompt, rewritePrompt } from "../src/rewrite.ts";
import { parseAnswers, extractJson } from "../src/chat-decider.ts";
import { parseSettings } from "../src/settings.ts";

test("the rewrite prompt keeps the original and names the strategy", () => {
  const prompt = buildRewritePrompt({
    original: "make hover nicer",
    path: ["coding", "implement"],
    strategy: { name: "Implement", instructions: "Be precise." },
  });
  assert.match(prompt, /make hover nicer/);
  assert.match(prompt, /Implement \(coding → implement\)/);
  assert.match(prompt, /<improved-prompt>/);
});

test("rewritePrompt reads the marked block and falls back to the raw reply", async () => {
  const marked = await rewritePrompt(
    { original: "x", path: ["coding"], strategy: { name: "Implement", instructions: "i" } },
    { complete: async () => "intro\n\n<improved-prompt>\nDo X with tests.\n</improved-prompt>\n" },
  );
  assert.equal(marked, "Do X with tests.");
  const raw = await rewritePrompt(
    { original: "x", path: ["coding"], strategy: { name: "Implement", instructions: "i" } },
    { complete: async () => "Just do X carefully." },
  );
  assert.equal(raw, "Just do X carefully.");
});

test("chat classifier JSON answers pick a choice label", () => {
  const questions = {
    route: {
      type: "choice" as const,
      instructions: "pick",
      criteria: { coding: "code", skip: "skip" },
    },
  };
  const answers = parseAnswers('{"answers":{"route":{"choice":"coding"}}}', questions);
  assert.equal(answers.route?.type, "choice");
  if (answers.route?.type === "choice") assert.equal(answers.route.choice, "coding");
  assert.deepEqual(extractJson("prefix {\"answers\":{}} suffix"), { answers: {} });
});

test("parseSettings reads handoff keys and falls back to better.model for the rewriter", () => {
  const settings = parseSettings({
    better: { model: "anthropic/claude-opus-4-5" },
    handoff: { enabled: true, timeoutMs: 5000, minConfidence: 0.6, bypassPrefix: "!" },
  });
  assert.equal(settings.rewriteModel, "anthropic/claude-opus-4-5");
  assert.equal(settings.timeoutMs, 5000);
  assert.equal(settings.minConfidence, 0.6);
  assert.equal(settings.bypassPrefix, "!");
  assert.throws(() => parseSettings({ handoff: { timeoutMs: 1 } }), /timeoutMs/);
});
