import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

const routes = [
  ["mistralai/mistral-nemo", "Mistral Nemo (OpenRouter)", "/openrouter/v1"],
  ["openai/gpt-4.1-mini", "GPT-4.1 Mini (OpenRouter)", "/openrouter/v1"],
  ["qwen/qwen4-35b-a3b", "Qwen4 35B (Hermes)", "/custom-iac-hermes/v1"],
  ["deepseek/deepseek-v4.1-flash-eco", "DeepSeek V4.1 Flash Eco", "/custom-iac-opengateway/v1"],
  ["morph-glm53-744b", "GLM 5.3 (Morph)", "/custom-iac-morphllm/v1"],
  ["google-ai-studio/gemini-3.8-flash", "Gemini 3.8 Flash", "/compat"],
  ["google-ai-studio/gemini-3.1-flash-lite", "Gemini 3.1 Flash Lite", "/compat"],
] as const;

export const sources = {
  OpenRouter: "/openrouter/v1",
  Hermes: "/custom-iac-hermes/v1",
  OpenGateway: "/custom-iac-opengateway/v1",
  Morph: "/custom-iac-morphllm/v1",
  Gemini: "/compat",
} as const;
export type Source = keyof typeof sources;
export const providers = Object.keys(sources) as Source[];
export type Entry = { id: string; wire: string; name: string; source: Source };

/** Match Gemini 4 Neon thinking levels by gateway ID, before Pi's source prefix. */
export function gatewayModelThinking(source: Source, wire: string) {
  if (source === "Gemini" && /^google-ai-studio[/]gemini-4-neon(?:-[0-9]{8})?$/.test(wire)) {
    return { reasoning: true, thinkingLevelMap: { off: null, minimal: null, xhigh: "xhigh" } };
  }
  return { reasoning: false };
}

function entry(source: Source, wire: string): Entry {
  const fixed = routes.find(([id, , path]) => path === sources[source] && wire === id);
  // Keep existing session IDs stable. Qualify additions to avoid cross-route collisions.
  return { source, wire, id: fixed ? wire : source.toLowerCase() + "/" + wire, name: fixed?.[1] ?? wire + " (" + source + ")" };
}
export const defaults = routes.map(([id, , path]) => entry(providers.find(s => sources[s] === path)!, id));

function valid(source: Source, id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9@][a-zA-Z0-9@._:/+-]{0,199}$/.test(id)
    && (source !== "Gemini" || (/^google-ai-studio[/]gemini-/.test(id) && !/decision|embedding|image|audio|live|tts|:batch/i.test(id)));
}

export function readState(path: string) {
  try { return readFileSync(path, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function selected(raw: string | undefined, origin: string): Entry[] {
  if (raw === undefined) return defaults;
  const state = JSON.parse(raw);
  if (state.origin !== origin) return defaults;
  if (!Array.isArray(state.models) || !state.models.length) throw new Error("Invalid model selection");
  return state.models.map(({ source, wire }: Entry) => {
    if (!providers.includes(source) || !valid(source, wire)) throw new Error("Invalid model selection");
    return entry(source, wire);
  });
}

export function save(path: string, previous: string | undefined, origin: string, choices: Entry[]) {
  const temp = path + "." + randomUUID();
  const models = choices.map(({ source, wire }) => ({ source, wire }));
  try {
    writeFileSync(temp, JSON.stringify({ origin, models }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    if (readState(path) !== previous) throw new Error("Selection changed");
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

export async function discover(origin: string, access: string, signal: AbortSignal, request = fetch) {
  return Promise.all(providers.map(async source => {
    try {
      const response = await request(origin + sources[source] + "/models", {
        headers: { "cf-access-token": access, "cf-aig-byok-alias": source === "Gemini" ? "chat" : "default" },
        redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      });
      if (!response.ok) throw new Error();
      const { data } = await response.json() as { data: { id: unknown; architecture?: { output_modalities?: string[] } }[] };
      const models = data.flatMap(row => {
        if (!valid(source, row?.id) || row.architecture?.output_modalities?.includes("text") === false) return [];
        return [entry(source, row.id)];
      });
      return { source, models };
    } catch { return { source, models: undefined }; }
  }));
}
