export interface HandoffSettings {
  readonly enabled: boolean;
  readonly bypassPrefix: string;
  readonly classifierModel?: string;
  readonly rewriteModel?: string;
  readonly timeoutMs: number;
  readonly minConfidence: number;
  readonly skipTrivial: boolean;
  readonly autoAccept: boolean;
  readonly cache: boolean;
  readonly treePath?: string;
}

export const DEFAULT_SETTINGS: HandoffSettings = {
  enabled: true,
  bypassPrefix: "~",
  timeoutMs: 8000,
  minConfidence: 0.45,
  skipTrivial: true,
  autoAccept: false,
  cache: true,
};

export class SettingsError extends Error {
  override readonly name = "SettingsError";
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SettingsError(`"${label}" in settings.json must be an object`);
  }
  return value as Record<string, unknown>;
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new SettingsError(`"${path}" must be a non-empty string`);
  }
  return value;
}

function optionalBoolean(value: unknown, path: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new SettingsError(`"${path}" must be a boolean`);
  return value;
}

function optionalNumber(value: unknown, path: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || Number.isNaN(value) || value < min || value > max) {
    throw new SettingsError(`"${path}" must be a number between ${min} and ${max}`);
  }
  return value;
}

/** Read `handoff` from Pi settings, falling back to `better` only for the rewrite model. */
export function parseSettings(piSettings: unknown): HandoffSettings {
  const root = asObject(piSettings, "settings");
  const handoff = asObject(root.handoff, "handoff");
  const better = asObject(root.better, "better");
  const rewriteModel = optionalString(handoff.rewriteModel, "handoff.rewriteModel") ?? optionalString(better.model, "better.model");
  return {
    enabled: optionalBoolean(handoff.enabled, "handoff.enabled", DEFAULT_SETTINGS.enabled),
    bypassPrefix: optionalString(handoff.bypassPrefix, "handoff.bypassPrefix") ?? DEFAULT_SETTINGS.bypassPrefix,
    classifierModel: optionalString(handoff.classifierModel, "handoff.classifierModel"),
    rewriteModel,
    timeoutMs: optionalNumber(handoff.timeoutMs, "handoff.timeoutMs", DEFAULT_SETTINGS.timeoutMs, 250, 120_000),
    minConfidence: optionalNumber(handoff.minConfidence, "handoff.minConfidence", DEFAULT_SETTINGS.minConfidence, 0, 1),
    skipTrivial: optionalBoolean(handoff.skipTrivial, "handoff.skipTrivial", DEFAULT_SETTINGS.skipTrivial),
    autoAccept: optionalBoolean(handoff.autoAccept, "handoff.autoAccept", DEFAULT_SETTINGS.autoAccept),
    cache: optionalBoolean(handoff.cache, "handoff.cache", DEFAULT_SETTINGS.cache),
    treePath: optionalString(handoff.treePath, "handoff.treePath"),
  };
}

export function toggleEnabled(settings: HandoffSettings, enabled: boolean): HandoffSettings {
  return { ...settings, enabled };
}

/** Overlay the in-TUI classifier choice (prefs file) on settings.json. */
export function withPrefs(settings: HandoffSettings, prefs: { classifierModel?: string }): HandoffSettings {
  return prefs.classifierModel ? { ...settings, classifierModel: prefs.classifierModel } : settings;
}
