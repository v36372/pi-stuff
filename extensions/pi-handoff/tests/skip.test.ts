import assert from "node:assert/strict";
import { test } from "node:test";
import { alreadyGood, heuristicSkip, stripBypassPrefix } from "../src/skip.ts";

const opts = { bypassPrefix: "~", skipTrivial: true };

test("heuristic skip catches acknowledgements, slash commands, and the bypass prefix", () => {
  assert.equal(heuristicSkip("ok", opts), "acknowledgement");
  assert.equal(heuristicSkip("thanks!", opts), "acknowledgement");
  assert.equal(heuristicSkip("lgtm", opts), "acknowledgement");
  assert.equal(heuristicSkip("/model", opts), "slash command");
  assert.equal(heuristicSkip("~ just send this", opts), "bypass prefix");
  assert.equal(heuristicSkip("", opts), "empty");
  assert.equal(heuristicSkip("go", opts), "acknowledgement");
  assert.equal(heuristicSkip("xy", opts), "too short");
});

test("heuristic skip lets real tasks through", () => {
  assert.equal(heuristicSkip("fix the login crash on empty password", opts), undefined);
  assert.equal(heuristicSkip("how does auth work in this repo?", opts), undefined);
  assert.equal(heuristicSkip("add a dark mode toggle to settings", opts), undefined);
});

test("skipTrivial false still honours the bypass prefix", () => {
  assert.equal(heuristicSkip("ok", { bypassPrefix: "~", skipTrivial: false }), undefined);
  assert.equal(heuristicSkip("~ok", { bypassPrefix: "~", skipTrivial: false }), "bypass prefix");
  assert.equal(stripBypassPrefix("~  send this", "~"), "send this");
});

test("alreadyGood treats identical or shorter rewrites as not worth showing", () => {
  assert.equal(alreadyGood("add tests", "add tests"), true);
  assert.equal(alreadyGood("add tests for login", "add tests"), true);
  assert.equal(alreadyGood("add tests", "Add tests for login: cover empty password, and say what proves it."), false);
});
