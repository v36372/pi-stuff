import assert from "node:assert/strict";
import { test } from "node:test";
import { applyReview, compareFits, renderCompare, reviewKey } from "../src/compare.ts";
import { promptReview } from "../src/review-flow.ts";

test("review keys map enter/a to accept, r/esc to reject, e to edit", () => {
  assert.equal(reviewKey("\r"), "accept");
  assert.equal(reviewKey("a"), "accept");
  assert.equal(reviewKey("r"), "reject");
  assert.equal(reviewKey("\x1b"), "reject");
  assert.equal(reviewKey("e"), "edit");
  assert.equal(reviewKey("x"), undefined);
});

test("applyReview sends improved on accept, original on reject, and edited text on edit", () => {
  assert.deepEqual(applyReview("accept", "old", "new"), { decision: "accept", text: "new", source: "improved" });
  assert.deepEqual(applyReview("reject", "old", "new"), { decision: "reject", text: "old", source: "original" });
  assert.deepEqual(applyReview("edit", "old", "new", "tweaked"), { decision: "edit", text: "tweaked", source: "edited" });
  assert.deepEqual(applyReview("edit", "old", "new"), { decision: "edit", text: "new", source: "improved" });
});

test("the side-by-side view fits the width and names both panes", () => {
  const lines = renderCompare(
    {
      original: "make hover nicer",
      improved: "Improve the hover tooltip in Header.tsx so it does not clip.",
      path: "coding → implement",
      confidence: 0.91,
      leaf: "implement",
    },
    80,
  );
  assert.ok(compareFits(lines, 80));
  assert.match(lines[0] ?? "", /coding → implement/);
  assert.match(lines.join("\n"), /ORIGINAL/);
  assert.match(lines.join("\n"), /IMPROVED/);
  assert.match(lines.at(-1) ?? "", /accept/);
});

test("narrow terminals stack the panes instead of overflowing", () => {
  const lines = renderCompare(
    {
      original: "fix it",
      improved: "Fix the crash in login.ts when password is empty.",
      path: "coding → debug",
      confidence: 0.7,
      leaf: "debug",
    },
    40,
  );
  assert.ok(compareFits(lines, 40));
  assert.ok(lines.some((line) => line.startsWith("ORIGINAL")));
});

test("promptReview accept and reject return the matching text", async () => {
  const prompt = {
    original: "old",
    improved: "new",
    path: "coding → implement",
    confidence: 0.9,
    leaf: "implement",
  };
  const accept = await promptReview(
    {
      mode: "tui",
      hasUI: true,
      custom: async (_factory, _options) => "accept",
    },
    prompt,
  );
  assert.equal(accept.text, "new");
  const reject = await promptReview(
    {
      mode: "tui",
      hasUI: true,
      custom: async () => "reject",
    },
    prompt,
  );
  assert.equal(reject.text, "old");
});

test("promptReview edit uses the editor result, and a cancelled editor returns to the overlay", async () => {
  let calls = 0;
  const result = await promptReview(
    {
      mode: "tui",
      hasUI: true,
      custom: async () => {
        calls += 1;
        return calls === 1 ? "edit" : "accept";
      },
      editor: async () => undefined,
    },
    { original: "old", improved: "new", path: "p", confidence: 1, leaf: "implement" },
  );
  assert.equal(calls, 2);
  assert.equal(result.text, "new");

  const edited = await promptReview(
    {
      mode: "tui",
      hasUI: true,
      custom: async () => "edit",
      editor: async () => "tweaked",
    },
    { original: "old", improved: "new", path: "p", confidence: 1, leaf: "implement" },
  );
  assert.equal(edited.text, "tweaked");
  assert.equal(edited.source, "edited");
});
