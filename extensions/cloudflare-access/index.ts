import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { openAICompletionsApi, type OAuthLoginCallbacks } from "@earendil-works/pi-ai/compat";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { accessRequest, parseOrigin, tokenExpiry } from "./gateway.ts";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { gatewayModelThinking, readState, save, selected, sources, type Entry } from "./catalog.ts";
import { picker } from "./picker.ts";

async function login(origin: string, { onProgress, signal }: OAuthLoginCallbacks) {
  onProgress?.("Complete Cloudflare Access sign-in in your browser.");
  const run = promisify(execFile);
  try {
    const options = { signal, timeout: 120_000, maxBuffer: 65536 };
    await run("cloudflared", ["access", "login", origin], options);
    const { stdout } = await run("cloudflared", ["access", "token", "--app=" + origin], options);
    const access = stdout.trim();
    return { access, refresh: "", expires: tokenExpiry(access), origin };
  } catch {
    signal?.throwIfAborted();
    throw new Error("Cloudflare login failed. Check cloudflared is on PATH and retry /login.");
  }
}

export default function (pi: ExtensionAPI) {
  let config: string;
  try {
    config = readFileSync(join(getAgentDir(), "cloudflare-access.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error("Cannot read cloudflare-access.json");
  }
  const origin = parseOrigin(config);
  const path = join(getAgentDir(), "cloudflare-access-models.json");
  const previous = readState(path);
  const models = selected(previous, origin);
  pi.registerCommand("cloudflare-models", {
    description: "Search, refresh and select Cloudflare gateway models",
    async handler(_, ctx) {
      if (!ctx.hasUI) return;
      const choices = await ctx.ui.custom<Entry[] | undefined>((tui, _theme, _keys, done) =>
        picker(models, origin, () => ctx.modelRegistry.getApiKeyForProvider("iac-cloudflare"), () => tui.requestRender(), done));
      if (!choices) return;
      try { save(path, previous, origin, choices); }
      catch {
        ctx.ui.notify("Could not save. Check file permissions or /reload if another session changed the selection.", "error");
        return;
      }
      await ctx.reload();
    },
  });
  pi.registerProvider("iac-cloudflare", {
    name: "Cloudflare Access (iac)",
    baseUrl: origin,
    api: "iac-cloudflare-chat",
    oauth: {
      name: "Cloudflare Access (iac)", login: callbacks => login(origin, callbacks),
      getApiKey(credential) {
        if (credential.origin !== origin) throw new Error("Gateway changed. Run /login again.");
        return credential.access;
      },
      async refreshToken() { throw new Error("Cloudflare Access expired. Run /login again."); },
    },
    models: models.map(({ id, name, source, wire }) => ({
      id, name, baseUrl: origin + sources[source], input: ["text"],
      ...gatewayModelThinking(source, wire),
      // Conservative client limits; Pi cost estimates are not configured.
      contextWindow: 32768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    })),
    streamSimple(model, context, options) {
      const route = models.find(row => row.id === model.id);
      if (!route || !options?.apiKey) throw new Error("Select a gateway model and run /login.");
      const path = sources[route.source];
      const access = options.apiKey;
      return openAICompletionsApi().streamSimple({
        ...model, id: route.wire, api: "openai-completions", baseUrl: origin + path,
        compat: { supportsStore: false, maxTokensField: "max_tokens" },
      }, context, {
        ...options, apiKey: "access-managed",
        fetch: async (input, init) => {
          const request = accessRequest(new Request(input, init), origin, path, access);
          return fetch(request, { redirect: "error" });
        },
      });
    },
  });
}
