import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionContext, InputEvent } from "@earendil-works/pi-coding-agent";
import { MemoryCache } from "./cache.ts";
import { promptReview } from "./review-flow.ts";
import { runPipeline, type PipelineResult } from "./pipeline.ts";
import { nodeDeciders, resolveDecider, sessionCompleter } from "./pi-models.ts";
import { parseSettings, type HandoffSettings } from "./settings.ts";
import { bundledTree, formatTree, loadClassifierTree, resolveTreePath, type ClassifierTree } from "./tree-config.ts";

const WIDGET = "handoff";
const STATUS = "handoff";

export interface HandoffRuntime {
  settings: HandoffSettings;
  tree: ClassifierTree;
  treePath: string;
  skipNext: boolean;
  enabledOverride?: boolean;
  readonly cache: MemoryCache<PipelineResult>;
}

export function createRuntime(): HandoffRuntime {
  return {
    settings: parseSettings({}),
    tree: bundledTree(),
    treePath: resolveTreePath({ cwd: process.cwd(), home: homedir() }),
    skipNext: false,
    cache: new MemoryCache<PipelineResult>(),
  };
}

export function refreshRuntime(runtime: HandoffRuntime, pi: ExtensionAPI, ctx: ExtensionContext): void {
  runtime.settings = parseSettings(pi.getSettings());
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

export function statusText(runtime: HandoffRuntime, deciderSource?: string): string {
  const on = isEnabled(runtime) ? "on" : "off";
  const bypass = runtime.settings.bypassPrefix ? `bypass ${runtime.settings.bypassPrefix}` : "no bypass prefix";
  const source = deciderSource ? ` · ${deciderSource}` : "";
  return `better-auto ${on} · ${bypass} · ${(runtime.settings.timeoutMs / 1000).toFixed(0)}s timeout${source}`;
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

export function registerHandoffCommands(pi: ExtensionAPI, runtime: HandoffRuntime): void {
  pi.registerCommand("better-auto", {
    description: "Toggle automatic prompt rewriting, show the classifier tree, or skip the next prompt",
    getArgumentCompletions: (prefix: string) => {
      const options = ["on", "off", "tree", "skip", "status"];
      const items = options
        .filter((value) => value.startsWith(prefix.trim()))
        .map((value) => ({ value, label: value }));
      return items.length ? items : null;
    },
    handler: async (args, ctx) => {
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
      const on = isEnabled(runtime) ? "on" : "off";
      ctx.ui.notify(
        [
          statusText(runtime),
          `tree ${runtime.treePath}`,
          `session override: ${runtime.enabledOverride === undefined ? "none" : on}`,
          `prefix ${runtime.settings.bypassPrefix} sends the rest unchanged`,
        ].join("\n"),
        "info",
      );
    },
  });
}
