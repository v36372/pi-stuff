import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext, InputEvent } from "@earendil-works/pi-coding-agent";
import { MemoryCache } from "./cache.ts";
import { authFilePath, keyStatus, statusWithoutSecret } from "./credentials.ts";
import { promptReview } from "./review-flow.ts";
import { runPipeline, type PipelineResult } from "./pipeline.ts";
import { nodeDeciders, parseModelName, resolveDecider, sessionCompleter } from "./pi-models.ts";
import { loadPrefs, mergePrefs, prefsFilePath, savePrefs, type HandoffPrefs } from "./prefs.ts";
import { parseSettings, withPrefs, type HandoffSettings } from "./settings.ts";
import { firstRunNeeded, promptFirstRun, runClassifierSetup, type SetupPaths } from "./setup-flow.ts";
import { bundledTree, formatTree, loadClassifierTree, resolveTreePath, type ClassifierTree } from "./tree-config.ts";

const WIDGET = "handoff";
const STATUS = "handoff";

export interface HandoffRuntime {
  settings: HandoffSettings;
  prefs: HandoffPrefs;
  tree: ClassifierTree;
  treePath: string;
  skipNext: boolean;
  setupAskedThisSession: boolean;
  enabledOverride?: boolean;
  readonly cache: MemoryCache<PipelineResult>;
  paths: SetupPaths;
}

export function createRuntime(paths?: Partial<SetupPaths>): HandoffRuntime {
  const resolved: SetupPaths = {
    authPath: paths?.authPath ?? authFilePath(),
    prefsPath: paths?.prefsPath ?? prefsFilePath(),
    env: paths?.env ?? process.env,
  };
  return {
    settings: parseSettings({}),
    prefs: {},
    tree: bundledTree(),
    treePath: resolveTreePath({ cwd: process.cwd(), home: homedir() }),
    skipNext: false,
    setupAskedThisSession: false,
    cache: new MemoryCache<PipelineResult>(),
    paths: resolved,
  };
}

export function refreshRuntime(runtime: HandoffRuntime, pi: ExtensionAPI, ctx: ExtensionContext): void {
  runtime.prefs = loadPrefs(runtime.paths.prefsPath);
  runtime.settings = withPrefs(parseSettings(pi.getSettings()), runtime.prefs);
  runtime.treePath = resolveTreePath({
    override: runtime.settings.treePath,
    cwd: ctx.cwd,
    home: homedir(),
  });
  runtime.tree = loadClassifierTree(runtime.treePath);
}

export function isEnabled(runtime: HandoffRuntime): boolean {
  if (runtime.enabledOverride !== undefined) return runtime.enabledOverride;
  return runtime.settings.enabled;
}

export function classifierStatus(runtime: HandoffRuntime, ctx?: ExtensionContext): { model: string; key: string } {
  const model = runtime.settings.classifierModel ?? "auto (first available, then chat, then keywords)";
  let provider: string | undefined;
  try {
    if (runtime.settings.classifierModel) provider = parseModelName(runtime.settings.classifierModel).provider;
  } catch {
    provider = undefined;
  }
  const auth = provider
    ? keyStatus(provider, { authPath: runtime.paths.authPath, env: runtime.paths.env })
    : ctx
      ? keyStatusFromRegistry(ctx)
      : { set: false, source: "none" as const };
  return { model, key: statusWithoutSecret(auth) };
}

function keyStatusFromRegistry(ctx: ExtensionContext): ReturnType<typeof keyStatus> {
  const available = ctx.modelRegistry.getProviderAuthStatus;
  if (typeof available !== "function") return { set: false, source: "none" };
  for (const model of ctx.modelRegistry.getModelsOfType("classifier")) {
    const status = ctx.modelRegistry.getProviderAuthStatus(model.provider);
    if (status.configured) {
      const source = status.source === "environment" ? "environment" : status.source === "stored" ? "stored" : "stored";
      return { set: true, source };
    }
  }
  return { set: false, source: "none" };
}

export function statusText(runtime: HandoffRuntime, ctx?: ExtensionContext): string {
  const on = isEnabled(runtime) ? "on" : "off";
  const bypass = runtime.settings.bypassPrefix ? `bypass ${runtime.settings.bypassPrefix}` : "no bypass prefix";
  const classifier = classifierStatus(runtime, ctx);
  return [
    `better-auto ${on} · ${bypass} · ${(runtime.settings.timeoutMs / 1000).toFixed(0)}s timeout`,
    `classifier ${classifier.model} · ${classifier.key}`,
  ].join("\n");
}

export async function handleInput(
  pi: ExtensionAPI,
  runtime: HandoffRuntime,
  event: InputEvent,
  ctx: ExtensionContext,
): Promise<{ action: "continue" } | { action: "transform"; text: string } | { action: "handled" }> {
  if (event.source === "extension") return { action: "continue" };
  if (event.streamingBehavior === "steer" || event.streamingBehavior === "followUp") return { action: "continue" };
  if (!isEnabled(runtime)) return { action: "continue" };
  if (runtime.skipNext) {
    runtime.skipNext = false;
    return { action: "continue" };
  }

  try {
    refreshRuntime(runtime, pi, ctx);
  } catch (error) {
    ctx.ui.notify(`better-auto config: ${error instanceof Error ? error.message : String(error)}`, "error");
    return { action: "continue" };
  }

  const original = event.text;
  ctx.ui.setWidget(WIDGET, [" Routing your prompt…", "  classifier tree · escape sends the original"]);
  ctx.ui.setStatus(STATUS, "better-auto");
  const signal = ctx.signal;

  try {
    const completer = sessionCompleter(ctx, runtime.settings.rewriteModel);
    const { decider, source } = await resolveDecider(ctx, runtime.settings, completer);
    const perNode = Object.fromEntries(
      Object.entries(runtime.tree.nodes).map(([id, node]) => [id, node.model]),
    );
    const result = await runPipeline(original, {
      tree: runtime.tree,
      settings: runtime.settings,
      decider,
      nodeDeciders: nodeDeciders(ctx, runtime.settings, perNode, decider),
      completer,
      signal,
      cache: runtime.settings.cache ? runtime.cache : undefined,
    });

    ctx.ui.setWidget(WIDGET, undefined);
    ctx.ui.setStatus(STATUS, undefined);

    if (result.kind === "skip") {
      if (result.reason === "bypass prefix") {
        return { action: "transform", text: result.original };
      }
      return { action: "continue" };
    }

    pi.appendEntry("better-auto", {
      prompt: result.original,
      improved: result.improved,
      leaf: result.route.leaf,
      path: result.route.path,
      confidence: result.route.confidence,
      source,
    });

    if (runtime.settings.autoAccept || (ctx.mode !== "tui" && ctx.mode !== "rpc")) {
      if (runtime.settings.autoAccept) {
        ctx.ui.notify(`better-auto sent the ${result.route.leaf} rewrite`, "info");
      }
      return { action: "transform", text: result.improved };
    }

    const reviewed = await promptReview(
      {
        mode: ctx.mode,
        hasUI: ctx.hasUI,
        custom: (factory, options) => ctx.ui.custom(factory as never, options as never),
        editor: (title, value) => ctx.ui.editor(title, value),
      },
      {
        original: result.original,
        improved: result.improved,
        path: result.route.path.join(" → "),
        confidence: result.route.confidence,
        leaf: result.route.leaf,
      },
    );
    return { action: "transform", text: reviewed.text };
  } catch (error) {
    ctx.ui.setWidget(WIDGET, undefined);
    ctx.ui.setStatus(STATUS, undefined);
    if (signal?.aborted) return { action: "continue" };
    ctx.ui.notify(`better-auto passed your original through: ${error instanceof Error ? error.message : String(error)}`, "warning");
    return { action: "continue" };
  }
}

export async function maybePromptFirstRun(pi: ExtensionAPI, runtime: HandoffRuntime, ctx: ExtensionContext): Promise<void> {
  if (runtime.setupAskedThisSession) return;
  if (!ctx.hasUI || (ctx.mode !== "tui" && ctx.mode !== "rpc")) return;
  try {
    refreshRuntime(runtime, pi, ctx);
  } catch {
    return;
  }
  const key = classifierKeyForPrompt(runtime, ctx);
  if (!firstRunNeeded(runtime.prefs, key)) return;
  runtime.setupAskedThisSession = true;
  const choice = await promptFirstRun(ctx);
  if (choice === "setup") {
    await runSetupCommand(runtime, ctx);
    return;
  }
  if (choice === "dismiss") {
    runtime.prefs = mergePrefs(runtime.prefs, { setupDismissed: true });
    savePrefs(runtime.prefs, runtime.paths.prefsPath);
    ctx.ui.notify("Won't ask again. /better-auto setup when you want a classifier key.", "info");
  }
}

export function registerHandoffCommands(pi: ExtensionAPI, runtime: HandoffRuntime): void {
  pi.registerCommand("better-auto", {
    description: "Toggle automatic prompt rewriting, set the classifier key, show the tree, or skip the next prompt",
    getArgumentCompletions: (prefix: string) => {
      const options = ["on", "off", "tree", "skip", "status", "setup", "key"];
      const items = options
        .filter((value) => value.startsWith(prefix.trim()))
        .map((value) => ({ value, label: value }));
      return items.length ? items : null;
    },
    handler: async (args, ctx) => {
      await handleBetterAutoCommand(args, runtime, pi, ctx);
    },
  });
}

export async function handleBetterAutoCommand(
  args: string,
  runtime: HandoffRuntime,
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
): Promise<void> {
  const command = args.trim().split(/\s+/)[0] ?? "";
  try {
    refreshRuntime(runtime, pi, ctx);
  } catch (error) {
    ctx.ui.notify(`better-auto config: ${error instanceof Error ? error.message : String(error)}`, "error");
    return;
  }
  if (command === "on") {
    runtime.enabledOverride = true;
    ctx.ui.notify("better-auto on: every prompt is routed before it is sent.", "info");
    return;
  }
  if (command === "off") {
    runtime.enabledOverride = false;
    ctx.ui.notify("better-auto off: prompts go through unchanged. Prefix still works after you turn it on.", "info");
    return;
  }
  if (command === "skip") {
    runtime.skipNext = true;
    ctx.ui.notify("The next prompt will skip rewriting.", "info");
    return;
  }
  if (command === "tree") {
    ctx.ui.notify(formatTree(runtime.tree), "info");
    return;
  }
  if (command === "setup" || command === "key") {
    await runSetupCommand(runtime, ctx);
    return;
  }
  const on = isEnabled(runtime) ? "on" : "off";
  ctx.ui.notify(
    [
      statusText(runtime, ctx),
      `tree ${runtime.treePath}`,
      `session override: ${runtime.enabledOverride === undefined ? "none" : on}`,
      `prefix ${runtime.settings.bypassPrefix} sends the rest unchanged`,
      "Set the classifier with /better-auto setup. The key is stored in Pi's auth.json, never in settings.json.",
    ].join("\n"),
    "info",
  );
}

async function runSetupCommand(runtime: HandoffRuntime, ctx: ExtensionContext): Promise<void> {
  const result = await runClassifierSetup(ctx, runtime.paths);
  if (!result) {
    ctx.ui.notify("better-auto setup cancelled.", "info");
    return;
  }
  runtime.prefs = mergePrefs(loadPrefs(runtime.paths.prefsPath), { classifierModel: result.classifierModel });
  runtime.settings = withPrefs(runtime.settings, runtime.prefs);
  ctx.ui.notify(
    [
      `Classifier is ${result.classifierModel}.`,
      `${statusWithoutSecret(result.key)}.`,
      result.wroteKey ? "Key saved in Pi's auth.json. It takes effect now — no restart." : "Existing key kept. Choice takes effect now.",
    ].join(" "),
    "info",
  );
}

function classifierKeyForPrompt(runtime: HandoffRuntime, ctx: ExtensionContext) {
  if (runtime.settings.classifierModel) {
    return keyStatus(safeProvider(runtime.settings.classifierModel), {
      authPath: runtime.paths.authPath,
      env: runtime.paths.env,
    });
  }
  const fromRegistry = keyStatusFromRegistry(ctx);
  if (fromRegistry.set) return fromRegistry;
  return keyStatus("typesafe", { authPath: runtime.paths.authPath, env: runtime.paths.env });
}

function safeProvider(model: string): string {
  try {
    return parseModelName(model).provider;
  } catch {
    return "typesafe";
  }
}
