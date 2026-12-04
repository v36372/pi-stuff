import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  anyClassifierKeySet,
  applyKeyToProcess,
  envVarForProvider,
  keyStatus,
  statusWithoutSecret,
  writeApiKey,
} from "../src/credentials.ts";
import { classifierStatus, createRuntime, handleBetterAutoCommand, maybePromptFirstRun, statusText } from "../src/intercept.ts";
import { loadPrefs, savePrefs } from "../src/prefs.ts";
import { applySecretKey, createSecretField, maskedDisplay, renderSecretPrompt } from "../src/secret-input.ts";
import { parseSettings, withPrefs } from "../src/settings.ts";
import { classifierChoices, firstRunKey, firstRunNeeded, labelChoice, renderFirstRun, runClassifierSetup } from "../src/setup-flow.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "pi-handoff-"));
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function isolatedPaths(dir = tempDir()) {
  return {
    authPath: join(dir, "auth.json"),
    prefsPath: join(dir, "handoff.json"),
    env: {} as NodeJS.ProcessEnv,
  };
}

test("writeApiKey merges into Pi auth.json with 0600 and status never includes the key", () => {
  const { authPath, env } = isolatedPaths();
  writeJson(authPath, { openai: { type: "api_key", key: "keep-me" } });
  writeApiKey("typesafe", "sk-secret-do-not-leak", authPath);
  const parsed = JSON.parse(readFileSync(authPath, "utf8")) as Record<string, { type: string; key: string }>;
  assert.equal(parsed.openai.key, "keep-me");
  assert.equal(parsed.typesafe.type, "api_key");
  assert.equal(parsed.typesafe.key, "sk-secret-do-not-leak");
  if (process.platform !== "win32") {
    assert.equal(statSync(authPath).mode & 0o777, 0o600);
  }
  const status = keyStatus("typesafe", { authPath, env });
  assert.deepEqual(status, { set: true, source: "stored" });
  const text = statusWithoutSecret(status);
  assert.match(text, /key set/);
  assert.doesNotMatch(text, /sk-secret/);
  assert.equal(JSON.stringify(status).includes("sk-secret"), false);
});

test("environment keys are reported without storing them, and process env can be applied immediately", () => {
  const env: NodeJS.ProcessEnv = {};
  const authPath = join(tempDir(), "missing.json");
  assert.equal(envVarForProvider("typesafe"), "TYPESAFE_API_KEY");
  assert.deepEqual(keyStatus("typesafe", { authPath, env }), { set: false, source: "none" });
  applyKeyToProcess("typesafe", "sk-live", env);
  assert.equal(env.TYPESAFE_API_KEY, "sk-live");
  const status = keyStatus("typesafe", { authPath, env });
  assert.equal(status.set, true);
  assert.equal(status.source, "environment");
  assert.equal(anyClassifierKeySet(["typesafe"], { env, authPath }), true);
  assert.doesNotMatch(statusWithoutSecret(status), /sk-live/);
});

test("prefs store the classifier model, never a key, and overlay settings.json", () => {
  const path = join(tempDir(), "handoff.json");
  savePrefs({ classifierModel: "typesafe/jev-latest", setupDismissed: true }, path);
  const prefs = loadPrefs(path);
  assert.equal(prefs.classifierModel, "typesafe/jev-latest");
  assert.equal(prefs.setupDismissed, true);
  assert.doesNotMatch(readFileSync(path, "utf8"), /sk-|api[_-]?key/i);
  const settings = withPrefs(parseSettings({ handoff: { classifierModel: "openrouter/typesafe/jev-1.14" } }), prefs);
  assert.equal(settings.classifierModel, "typesafe/jev-latest");
});

test("secret field stores the value but renders only a mask", () => {
  const field = createSecretField();
  assert.equal(applySecretKey(field, "s"), "char");
  assert.equal(applySecretKey(field, "k"), "char");
  assert.equal(field.value, "sk");
  assert.equal(maskedDisplay(field.value), "••");
  assert.equal(applySecretKey(field, "\x7f"), "char");
  assert.equal(field.value, "s");
  assert.equal(applySecretKey(field, "\r"), "submit");
  assert.equal(applySecretKey(field, "\x1b"), "cancel");
  const lines = renderSecretPrompt("API key for typesafe (hidden)", field).join("\n");
  assert.match(lines, /•/);
  assert.doesNotMatch(lines, /\bsk\b/);
  assert.doesNotMatch(lines, /API key for typesafe \(hidden\).*s/);
});

test("first-run keys: enter sets up, esc skips, d dismisses, and the prompt is skipped when a key exists", () => {
  assert.equal(firstRunKey("\r"), "setup");
  assert.equal(firstRunKey("s"), "setup");
  assert.equal(firstRunKey("\x1b"), "skip");
  assert.equal(firstRunKey("n"), "skip");
  assert.equal(firstRunKey("d"), "dismiss");
  assert.equal(firstRunNeeded({}, { set: false, source: "none" }), true);
  assert.equal(firstRunNeeded({ setupDismissed: true }, { set: false, source: "none" }), false);
  assert.equal(firstRunNeeded({}, { set: true, source: "stored" }), false);
  assert.match(renderFirstRun().join("\n"), /don't ask again/i);
});

test("classifier choices always include TypeSafe Jev and label whether a key is set", () => {
  const names = classifierChoices([{ provider: "openrouter", id: "typesafe/jev-1.14" }]);
  assert.equal(names[0], "typesafe/jev-latest");
  assert.ok(names.includes("openrouter/typesafe/jev-1.14"));
  assert.match(labelChoice("typesafe/jev-latest", { set: false, source: "none" }), /needs key/);
  assert.match(labelChoice("typesafe/jev-latest", { set: true, source: "stored" }), /key set/);
});

test("/better-auto status names the classifier and whether a key is set, never the key", async () => {
  const paths = isolatedPaths();
  writeApiKey("typesafe", "sk-do-not-print-this", paths.authPath);
  savePrefs({ classifierModel: "typesafe/jev-latest" }, paths.prefsPath);
  const runtime = createRuntime(paths);
  runtime.settings = withPrefs(parseSettings({}), loadPrefs(paths.prefsPath));
  const status = classifierStatus(runtime);
  assert.equal(status.model, "typesafe/jev-latest");
  assert.match(status.key, /key set/);
  assert.doesNotMatch(status.key, /sk-do-not-print-this/);
  const text = statusText(runtime);
  assert.match(text, /typesafe\/jev-latest/);
  assert.doesNotMatch(text, /sk-do-not-print-this/);

  const notes: string[] = [];
  const ctx = setupCtx({ notes });
  const pi = { getSettings: () => ({}) } as unknown as ExtensionAPI;
  await handleBetterAutoCommand("", runtime, pi, ctx);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /typesafe\/jev-latest/);
  assert.match(notes[0]!, /key set/);
  assert.doesNotMatch(notes[0]!, /sk-do-not-print-this/);
  assert.match(notes[0]!, /auth\.json/);
});

test("/better-auto setup writes the key to auth.json, applies it now, and never prints it", async () => {
  const paths = isolatedPaths();
  const notes: string[] = [];
  const secret = "sk-from-setup-must-stay-hidden";
  const ctx = setupCtx({
    notes,
    select: "typesafe/jev-latest  ·  needs key",
    secret,
  });
  const runtime = createRuntime(paths);
  const pi = { getSettings: () => ({}) } as unknown as ExtensionAPI;
  await handleBetterAutoCommand("setup", runtime, pi, ctx);
  const stored = JSON.parse(readFileSync(paths.authPath, "utf8")) as { typesafe: { type: string; key: string } };
  assert.equal(stored.typesafe.key, secret);
  assert.equal(paths.env.TYPESAFE_API_KEY, secret);
  assert.equal(loadPrefs(paths.prefsPath).classifierModel, "typesafe/jev-latest");
  assert.equal(runtime.settings.classifierModel, "typesafe/jev-latest");
  assert.equal(notes.some((note) => note.includes(secret)), false);
  assert.match(notes.at(-1) ?? "", /takes effect now/i);
  if (process.platform !== "win32") {
    assert.equal(statSync(paths.authPath).mode & 0o777, 0o600);
  }
});

test("/better-auto key is an alias of setup", async () => {
  const paths = isolatedPaths();
  writeApiKey("typesafe", "already-there", paths.authPath);
  const notes: string[] = [];
  const ctx = setupCtx({
    notes,
    select: "typesafe/jev-latest  ·  key set",
    confirm: true,
  });
  const runtime = createRuntime(paths);
  const pi = { getSettings: () => ({}) } as unknown as ExtensionAPI;
  await handleBetterAutoCommand("key", runtime, pi, ctx);
  assert.match(notes.at(-1) ?? "", /Existing key kept/);
  assert.doesNotMatch(notes.join("\n"), /already-there/);
});

test("runClassifierSetup can replace an existing key from a masked prompt", async () => {
  const paths = isolatedPaths();
  writeApiKey("typesafe", "old-key", paths.authPath);
  const ctx = setupCtx({
    select: "typesafe/jev-latest  ·  key set",
    confirm: false,
    secret: "new-key-value",
  });
  const result = await runClassifierSetup(ctx, paths);
  assert.equal(result?.wroteKey, true);
  assert.equal(result?.classifierModel, "typesafe/jev-latest");
  const stored = JSON.parse(readFileSync(paths.authPath, "utf8")) as { typesafe: { key: string } };
  assert.equal(stored.typesafe.key, "new-key-value");
  assert.doesNotMatch(JSON.stringify(result), /new-key-value|old-key/);
});

test("first-run overlay: dismiss persists, skip is session-only, setup runs the wizard, existing keys skip the prompt", async () => {
  const pi = { getSettings: () => ({}) } as unknown as ExtensionAPI;

  const dismissed = isolatedPaths();
  const dismissNotes: string[] = [];
  const dismissRuntime = createRuntime(dismissed);
  await maybePromptFirstRun(pi, dismissRuntime, setupCtx({ notes: dismissNotes, firstRun: "dismiss" }));
  assert.equal(loadPrefs(dismissed.prefsPath).setupDismissed, true);
  assert.equal(dismissRuntime.setupAskedThisSession, true);
  await maybePromptFirstRun(pi, createRuntime(dismissed), setupCtx({ firstRun: "setup" }));
  assert.equal(existsSync(dismissed.authPath), false);

  const skipped = isolatedPaths();
  const skipRuntime = createRuntime(skipped);
  await maybePromptFirstRun(pi, skipRuntime, setupCtx({ firstRun: "skip" }));
  assert.equal(skipRuntime.setupAskedThisSession, true);
  assert.equal(loadPrefs(skipped.prefsPath).setupDismissed, undefined);
  await maybePromptFirstRun(pi, skipRuntime, setupCtx({ firstRun: "setup" }));
  assert.equal(existsSync(skipped.authPath), false);

  const setupPaths = isolatedPaths();
  const setupRuntime = createRuntime(setupPaths);
  await maybePromptFirstRun(
    pi,
    setupRuntime,
    setupCtx({
      firstRun: "setup",
      select: "typesafe/jev-latest  ·  needs key",
      secret: "sk-first-run",
    }),
  );
  assert.equal(loadPrefs(setupPaths.prefsPath).classifierModel, "typesafe/jev-latest");
  assert.equal(JSON.parse(readFileSync(setupPaths.authPath, "utf8")).typesafe.key, "sk-first-run");

  const keyed = isolatedPaths();
  writeApiKey("typesafe", "already", keyed.authPath);
  savePrefs({ classifierModel: "typesafe/jev-latest" }, keyed.prefsPath);
  const keyedRuntime = createRuntime(keyed);
  await maybePromptFirstRun(pi, keyedRuntime, setupCtx({ firstRun: "setup" }));
  assert.equal(keyedRuntime.setupAskedThisSession, false);

  const registry = isolatedPaths();
  const registryRuntime = createRuntime(registry);
  await maybePromptFirstRun(
    pi,
    registryRuntime,
    setupCtx({
      firstRun: "setup",
      registryConfigured: true,
    }),
  );
  assert.equal(registryRuntime.setupAskedThisSession, false);
});

function setupCtx(options: {
  notes?: string[];
  select?: string;
  confirm?: boolean;
  secret?: string;
  firstRun?: "setup" | "skip" | "dismiss";
  registryConfigured?: boolean;
} = {}): ExtensionCommandContext {
  let customCalls = 0;
  return {
    mode: "tui",
    hasUI: true,
    cwd: process.cwd(),
    modelRegistry: {
      getModelsOfType: () =>
        options.registryConfigured ? [{ provider: "openrouter", id: "typesafe/jev-1.14" }] : [],
      getProviderAuthStatus: () =>
        options.registryConfigured
          ? { configured: true, source: "stored" }
          : { configured: false, source: "none" },
      refresh: async () => ({}),
    },
    ui: {
      notify: (message: string) => options.notes?.push(message),
      select: async (_title: string, labels: string[]) => options.select ?? labels[0],
      confirm: async () => options.confirm ?? true,
      custom: async () => {
        customCalls += 1;
        if (options.firstRun && customCalls === 1) return options.firstRun;
        return options.secret;
      },
    },
  } as unknown as ExtensionCommandContext;
}
