import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir, readStoredCredential } from "@earendil-works/pi-coding-agent";

const ENV_BY_PROVIDER: Readonly<Record<string, string>> = {
  typesafe: "TYPESAFE_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  "cloudflare-workers-ai": "CLOUDFLARE_API_KEY",
  "vercel-ai-gateway": "AI_GATEWAY_API_KEY",
  openai: "OPENAI_API_KEY",
  "github-copilot": "COPILOT_GITHUB_TOKEN",
  opencode: "OPENCODE_API_KEY",
  "opencode-go": "OPENCODE_API_KEY",
  baseten: "BASETEN_API_KEY",
  radius: "RADIUS_API_KEY",
};

export type KeySource = "stored" | "environment" | "none";

export interface KeyStatus {
  readonly set: boolean;
  readonly source: KeySource;
}

export function authFilePath(agentDir = getAgentDir()): string {
  return join(agentDir, "auth.json");
}

export function envVarForProvider(provider: string): string {
  return ENV_BY_PROVIDER[provider] ?? `${provider.replaceAll("-", "_").toUpperCase()}_API_KEY`;
}

function storedLooksLikeApiKey(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const cred = value as { type?: unknown; key?: unknown };
  return cred.type === "api_key" && typeof cred.key === "string" && cred.key.length > 0;
}

/** Whether a key is present. Never returns the key itself. */
export function keyStatus(provider: string, options: { authPath?: string; env?: NodeJS.ProcessEnv } = {}): KeyStatus {
  const env = options.env ?? process.env;
  const envName = envVarForProvider(provider);
  if (typeof env[envName] === "string" && env[envName]!.length > 0) {
    return { set: true, source: "environment" };
  }
  const stored = readStoredCredential(provider, options.authPath ?? authFilePath());
  if (storedLooksLikeApiKey(stored)) return { set: true, source: "stored" };
  return { set: false, source: "none" };
}

export function anyClassifierKeySet(
  providers: readonly string[],
  options: { authPath?: string; env?: NodeJS.ProcessEnv } = {},
): boolean {
  return providers.some((provider) => keyStatus(provider, options).set);
}

/**
 * Write an API key into Pi's auth.json (the same file `/login` uses).
 * Mode 0600 on the file, 0700 on the directory. Does not log the key.
 */
export function writeApiKey(provider: string, key: string, authPath = authFilePath()): void {
  if (!provider.trim()) throw new Error("provider is required");
  if (!key) throw new Error("API key is empty");
  const dir = dirname(authPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // The directory may already exist with a mode we cannot change.
  }

  let data: Record<string, unknown> = {};
  if (existsSync(authPath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(authPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      data = {};
    }
  }
  data[provider] = { type: "api_key", key };
  const tmp = `${authPath}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, authPath);
  chmodSync(authPath, 0o600);
}

/** Make this process see the key immediately, without waiting for auth.json reload. */
export function applyKeyToProcess(provider: string, key: string, env: NodeJS.ProcessEnv = process.env): void {
  env[envVarForProvider(provider)] = key;
}

export function statusWithoutSecret(status: KeyStatus): string {
  if (!status.set) return "key not set";
  if (status.source === "environment") return "key set (environment)";
  if (status.source === "stored") return "key set (Pi auth.json)";
  return "key set";
}
