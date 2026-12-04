import { run, type Decider } from "@osolmaz/switch";
import { cacheKey, MemoryCache } from "./cache.ts";
import { alreadyGood, heuristicSkip, stripBypassPrefix } from "./skip.ts";
import { rewritePrompt, type Completer } from "./rewrite.ts";
import type { HandoffSettings } from "./settings.ts";
import { TimeoutError, withTimeout } from "./timeout.ts";
import { domainOf, multiplexingDecider, routeMachine, type RouteResult, withNodeId } from "./tree.ts";
import type { ClassifierTree } from "./tree-config.ts";

export interface PipelineSkip {
  readonly kind: "skip";
  readonly reason: string;
  readonly original: string;
}

export interface PipelineReview {
  readonly kind: "review";
  readonly original: string;
  readonly improved: string;
  readonly route: RouteResult;
}

export type PipelineResult = PipelineSkip | PipelineReview;

export interface PipelineDeps {
  readonly tree: ClassifierTree;
  readonly settings: HandoffSettings;
  readonly decider: Decider;
  readonly nodeDeciders?: Readonly<Record<string, Decider>>;
  readonly completer: Completer;
  readonly signal?: AbortSignal;
  readonly cache?: MemoryCache<PipelineResult>;
  readonly now?: () => number;
}

export async function runPipeline(text: string, deps: PipelineDeps): Promise<PipelineResult> {
  const original = text;
  if (!deps.settings.enabled) return { kind: "skip", reason: "disabled", original };

  const bypassed = heuristicSkip(original, {
    bypassPrefix: deps.settings.bypassPrefix,
    skipTrivial: deps.settings.skipTrivial,
  });
  if (bypassed === "bypass prefix") {
    return { kind: "skip", reason: bypassed, original: stripBypassPrefix(original, deps.settings.bypassPrefix) };
  }
  if (bypassed) return { kind: "skip", reason: bypassed, original };

  const key = deps.settings.cache
    ? cacheKey([deps.tree.name, deps.tree.domainVersion, original, deps.settings.classifierModel, deps.settings.rewriteModel])
    : undefined;
  if (key && deps.cache) {
    const hit = deps.cache.get(key, deps.now?.());
    if (hit) return hit;
  }

  try {
    const result = await withTimeout(runUncached(original, deps), deps.settings.timeoutMs, deps.signal);
    if (key && deps.cache && result.kind === "review") deps.cache.set(key, result, deps.now?.());
    return result;
  } catch (error) {
    if (error instanceof TimeoutError) return { kind: "skip", reason: "timeout", original };
    if (deps.signal?.aborted) return { kind: "skip", reason: "cancelled", original };
    return { kind: "skip", reason: error instanceof Error ? error.message : String(error), original };
  }
}

async function runUncached(original: string, deps: PipelineDeps): Promise<PipelineResult> {
  const decider = multiplexingDecider(deps.decider, deps.nodeDeciders ?? {});
  const routed = await routeWithNodeId(deps.tree, original, decider);
  if (routed.ended !== "done" || routed.error) {
    return { kind: "skip", reason: routed.error ?? `routing ${routed.ended}`, original };
  }
  if (routed.action === "skip") {
    return { kind: "skip", reason: routed.reason ?? "classifier skip", original };
  }
  if (routed.confidence < deps.settings.minConfidence) {
    return { kind: "skip", reason: `low confidence (${routed.confidence.toFixed(2)})`, original };
  }
  const strategyId = routed.strategy;
  const strategy = strategyId ? deps.tree.strategies[strategyId] : undefined;
  if (!strategy) return { kind: "skip", reason: `missing strategy ${strategyId ?? ""}`, original };

  const improved = await rewritePrompt({ original, strategy, path: routed.path }, deps.completer, deps.signal);
  if (alreadyGood(original, improved)) {
    return { kind: "skip", reason: "already good", original };
  }
  return { kind: "review", original, improved, route: routed };
}

async function routeWithNodeId(tree: ClassifierTree, prompt: string, decider: Decider): Promise<RouteResult> {
  const machine = withNodeId(routeMachine(tree, prompt));
  const result = await run(domainOf(tree), machine, decider);
  const leafId = result.state.leaf ?? "skip";
  const leaf = tree.leaves[leafId] ?? { action: "skip" as const, reason: `Unknown leaf "${leafId}"` };
  return {
    leaf: leafId,
    action: leaf.action,
    strategy: leaf.strategy,
    reason: leaf.reason,
    path: result.state.path,
    hops: result.state.hops,
    confidence: result.state.confidence,
    steps: result.steps,
    ended: result.ended,
    error: result.error,
  };
}
