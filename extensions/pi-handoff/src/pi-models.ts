import { ModelNotFoundError, piAiDecider } from "@osolmaz/switch/models";
import type { Decider } from "@osolmaz/switch";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { chatDecider } from "./chat-decider.ts";
import { heuristicDecider } from "./heuristic-decider.ts";
import type { Completer } from "./rewrite.ts";
import type { HandoffSettings } from "./settings.ts";

export function parseModelName(name: string): { provider: string; id: string } {
  const slash = name.indexOf("/");
  if (slash <= 0) throw new Error(`a model is named provider/id, not "${name}"`);
  return { provider: name.slice(0, slash), id: name.slice(slash + 1) };
}

export function sessionCompleter(ctx: ExtensionContext, modelName?: string): Completer {
  return {
    async complete(prompt, signal) {
      const model = resolveChatModel(ctx, modelName);
      if (!model) throw new Error("No model is selected; pick one with /model.");
      const response = await ctx.modelRegistry.complete(
        model,
        {
          messages: [
            {
              role: "user",
              content: [{ type: "text", text: prompt }],
              timestamp: Date.now(),
            },
          ],
        },
        { signal, cacheRetention: "none" },
      );
      if (response.stopReason === "error" || response.stopReason === "aborted") {
        throw new Error(response.errorMessage || `request ${response.stopReason}`);
      }
      return response.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
    },
  };
}

function resolveChatModel(ctx: ExtensionContext, modelName?: string) {
  if (modelName) {
    const { provider, id } = parseModelName(modelName);
    const found = ctx.modelRegistry.find(provider, id);
    if (!found) throw new Error(`Pi has no chat model ${modelName}.`);
    return found;
  }
  return ctx.model;
}

export async function resolveDecider(ctx: ExtensionContext, settings: HandoffSettings, completer: Completer): Promise<{ decider: Decider; source: string }> {
  const timeoutMs = Math.max(500, Math.floor(settings.timeoutMs / 3));
  if (settings.classifierModel) {
    try {
      return {
        decider: piAiDecider(settings.classifierModel, { registry: ctx.modelRegistry, timeoutMs }),
        source: settings.classifierModel,
      };
    } catch (error) {
      if (!(error instanceof ModelNotFoundError)) throw error;
    }
  }
  const available = await ctx.modelRegistry.getAvailableOfType("classifier");
  const first = available[0];
  if (first) {
    const name = `${first.provider}/${first.id}`;
    return {
      decider: piAiDecider(name, { registry: ctx.modelRegistry, timeoutMs }),
      source: name,
    };
  }
  if (resolveChatModel(ctx, settings.rewriteModel) || ctx.model) {
    return {
      decider: chatDecider(completer, { model: settings.rewriteModel ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined) }),
      source: "chat fallback",
    };
  }
  return { decider: heuristicDecider(), source: "heuristic" };
}

export function nodeDeciders(
  ctx: ExtensionContext,
  settings: HandoffSettings,
  treeModels: Readonly<Record<string, string | undefined>>,
  fallback: Decider,
): Record<string, Decider> {
  const timeoutMs = Math.max(500, Math.floor(settings.timeoutMs / 3));
  const out: Record<string, Decider> = {};
  for (const [node, name] of Object.entries(treeModels)) {
    if (!name) continue;
    try {
      out[node] = piAiDecider(name, { registry: ctx.modelRegistry, timeoutMs });
    } catch {
      out[node] = fallback;
    }
  }
  return out;
}
