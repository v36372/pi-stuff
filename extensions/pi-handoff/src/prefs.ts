import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface HandoffPrefs {
  readonly classifierModel?: string;
  readonly setupDismissed?: boolean;
}

export function prefsFilePath(agentDir = getAgentDir()): string {
  return join(agentDir, "handoff.json");
}

export function loadPrefs(path = prefsFilePath()): HandoffPrefs {
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const raw = parsed as Record<string, unknown>;
    const classifierModel = typeof raw.classifierModel === "string" && raw.classifierModel.includes("/")
      ? raw.classifierModel
      : undefined;
    const setupDismissed = raw.setupDismissed === true;
    return { classifierModel, setupDismissed };
  } catch {
    return {};
  }
}

export function savePrefs(prefs: HandoffPrefs, path = prefsFilePath()): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const next = {
    classifierModel: prefs.classifierModel,
    setupDismissed: prefs.setupDismissed === true ? true : undefined,
  };
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  chmodSync(path, 0o600);
}

export function mergePrefs(current: HandoffPrefs, patch: HandoffPrefs): HandoffPrefs {
  return {
    classifierModel: patch.classifierModel ?? current.classifierModel,
    setupDismissed: patch.setupDismissed ?? current.setupDismissed,
  };
}
