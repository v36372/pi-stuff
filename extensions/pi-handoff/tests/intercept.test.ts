import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext, InputEvent } from "@earendil-works/pi-coding-agent";
import { createRuntime, handleInput, isEnabled } from "../src/intercept.ts";
import { applyReview } from "../src/compare.ts";

function isolatedRuntime() {
  const dir = mkdtempSync(join(tmpdir(), "pi-handoff-"));
  return createRuntime({
    authPath: join(dir, "auth.json"),
    prefsPath: join(dir, "handoff.json"),
    env: {},
  });
}

function event(text: string, extra: Partial<InputEvent> = {}): InputEvent {
  return { type: "input", text, source: "interactive", ...extra };
}

function mockPi(): ExtensionAPI {
  const entries: unknown[] = [];
  return {
    getSettings: () => ({ handoff: { enabled: true, timeoutMs: 2000 } }),
    appendEntry: (_type: string, data: unknown) => {
      entries.push(data);
    },
  } as unknown as ExtensionAPI;
}

function mockCtx(options: { custom?: () => Promise<"accept" | "reject" | "edit">; completeText?: string } = {}): ExtensionContext {
  const completeText =
    options.completeText ??
    "<improved-prompt>\nAdd a dark mode toggle on the settings screen. Keep existing theme tokens. Success: the toggle persists and contrast stays AA.\n</improved-prompt>";
  return {
    mode: "tui",
    hasUI: true,
    cwd: process.cwd(),
    signal: undefined,
    model: { provider: "fake", id: "chat" },
    modelRegistry: {
      complete: async (_model: unknown, context: { messages?: { content?: { type: string; text: string }[] }[] }) => {
        const text = context.messages?.[0]?.content?.find((part) => part.type === "text")?.text ?? "";
        const reply = text.includes("You are a classifier")
          ? text.includes("What kind of coding work")
            ? JSON.stringify({ answers: { route: { choice: "implement" } } })
            : JSON.stringify({ answers: { route: { choice: "coding" } } })
          : completeText;
        return {
          stopReason: "stop",
          errorMessage: undefined,
          content: [{ type: "text", text: reply }],
        };
      },
      getAvailableOfType: async () => [],
      getModelsOfType: () => [],
      getProviderAuthStatus: () => ({ configured: false, source: "none" }),
      refresh: async () => ({}),
      find: () => undefined,
      findOfType: () => undefined,
      getModelOfType: () => undefined,
      classify: async () => ({ stopReason: "error", answers: {} }),
    },
    ui: {
      setWidget() {},
      setStatus() {},
      notify() {},
      custom: async () => (options.custom ? options.custom() : "accept"),
      editor: async () => undefined,
    },
  } as unknown as ExtensionContext;
}

test("extension-sourced and steering messages are not intercepted", async () => {
  const runtime = isolatedRuntime();
  const pi = mockPi();
  const ctx = mockCtx();
  assert.deepEqual(await handleInput(pi, runtime, event("add a feature", { source: "extension" }), ctx), { action: "continue" });
  assert.deepEqual(await handleInput(pi, runtime, event("add a feature", { streamingBehavior: "steer" }), ctx), { action: "continue" });
});

test("skipNext sends the following prompt unchanged", async () => {
  const runtime = isolatedRuntime();
  runtime.skipNext = true;
  const result = await handleInput(mockPi(), runtime, event("add a dark mode toggle"), mockCtx());
  assert.deepEqual(result, { action: "continue" });
  assert.equal(runtime.skipNext, false);
});

test("disabled runtime passes every prompt through", async () => {
  const runtime = isolatedRuntime();
  runtime.enabledOverride = false;
  assert.equal(isEnabled(runtime), false);
  const result = await handleInput(mockPi(), runtime, event("add a dark mode toggle"), mockCtx());
  assert.deepEqual(result, { action: "continue" });
});

test("accept sends the improved prompt and reject sends the original", async () => {
  const accepted = await handleInput(mockPi(), isolatedRuntime(), event("add a dark mode toggle to settings"), mockCtx({ custom: async () => "accept" }));
  assert.equal(accepted.action, "transform");
  if (accepted.action === "transform") {
    assert.match(accepted.text, /dark mode/);
    assert.notEqual(accepted.text, "add a dark mode toggle to settings");
  }

  const original = "add a dark mode toggle to settings";
  const rejected = await handleInput(mockPi(), isolatedRuntime(), event(original), mockCtx({ custom: async () => "reject" }));
  assert.equal(rejected.action, "transform");
  if (rejected.action === "transform") assert.equal(rejected.text, original);
});

test("the accept/reject mapping used by the overlay is stable", () => {
  assert.equal(applyReview("accept", "o", "i").text, "i");
  assert.equal(applyReview("reject", "o", "i").text, "o");
});
