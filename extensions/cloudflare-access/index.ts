import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { openAICompletionsApi, type OAuthLoginCallbacks } from "@earendil-works/pi-ai/compat";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { accessRequest, parseOrigin, tokenExpiry } from "./gateway.ts";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const routes = [
  ["mistralai/mistral-nemo", "Mistral Nemo (OpenRouter)", "/openrouter/v1"],
  ["openai/gpt-4.1-mini", "GPT-4.1 Mini (OpenRouter)", "/openrouter/v1"],
  ["qwen/qwen4-35b-a3b", "Qwen4 35B (Hermes)", "/custom-iac-hermes/v1"],
  ["deepseek/deepseek-v4.1-flash-eco", "DeepSeek V4.1 Flash Eco", "/custom-iac-opengateway/v1"],
  ["morph-glm53-744b", "GLM 5.3 (Morph)", "/custom-iac-morphllm/v1"],
  ["google-ai-studio/gemini-3.8-flash", "Gemini 3.8 Flash", "/compat"],
  ["google-ai-studio/gemini-3.1-flash-lite", "Gemini 3.1 Flash Lite", "/compat"],
] as const;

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
    models: routes.map(([id, name, path]) => ({
      id, name, baseUrl: origin + path, input: ["text"], reasoning: false,
      // Conservative client limits; Pi cost estimates are not configured.
      contextWindow: 32768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    })),
    streamSimple(model, context, options) {
      const route = routes.find(([id]) => id === model.id);
      if (!route || !options?.apiKey) throw new Error("Select a gateway model and run /login.");
      const path = route[2];
      const access = options.apiKey;
      return openAICompletionsApi().streamSimple({
        ...model, api: "openai-completions", baseUrl: origin + path,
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
