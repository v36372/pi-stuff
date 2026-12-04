import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyKeyToProcess, authFilePath, keyStatus, writeApiKey, type KeyStatus } from "./credentials.ts";
import { parseModelName } from "./pi-models.ts";
import { loadPrefs, mergePrefs, prefsFilePath, savePrefs, type HandoffPrefs } from "./prefs.ts";
import { promptSecret } from "./secret-input.ts";

const DEFAULT_CLASSIFIER = "typesafe/jev-latest";

export type FirstRunChoice = "setup" | "skip" | "dismiss";

export function firstRunNeeded(prefs: HandoffPrefs, classifierKey: KeyStatus): boolean {
  if (prefs.setupDismissed) return false;
  return !classifierKey.set;
}

export function firstRunKey(data: string): FirstRunChoice | undefined {
  if (data === "\r" || data === "\n" || data === "\x0d") return "setup";
  if (data === "\x1b" || data === "\x03") return "skip";
  const key = data.replace(/\x1b\[.*?[~A-Z]|[\x00-\x1f]/g, "").toLowerCase();
  if (key === "s" || key === "y" || key === "a") return "setup";
  if (key === "n" || key === "q") return "skip";
  if (key === "d") return "dismiss";
  return undefined;
}

export function renderFirstRun(width = 72): string[] {
  return [
    "better-auto: no classifier key yet",
    "",
    "A cheap classifier (TypeSafe Jev, or another signed-in decision model)",
    "routes your prompt. Without a key, better-auto falls back to keywords.",
    "",
    "  Enter / s   set classifier and key now",
    "  Esc / n     skip for this session",
    "  d           don't ask again",
  ].map((line) => line.slice(0, width));
}

export function classifierChoices(models: readonly { provider: string; id: string }[]): string[] {
  const names = models.map((model) => `${model.provider}/${model.id}`);
  if (!names.includes(DEFAULT_CLASSIFIER)) names.unshift(DEFAULT_CLASSIFIER);
  return [...new Set(names)];
}

export function labelChoice(name: string, status: KeyStatus): string {
  return `${name}  ·  ${status.set ? "key set" : "needs key"}`;
}

export interface SetupPaths {
  readonly authPath: string;
  readonly prefsPath: string;
  readonly env?: NodeJS.ProcessEnv;
}

export function defaultSetupPaths(): SetupPaths {
  return { authPath: authFilePath(), prefsPath: prefsFilePath(), env: process.env };
}

export interface SetupResult {
  readonly classifierModel: string;
  readonly key: KeyStatus;
  readonly wroteKey: boolean;
}

export async function runClassifierSetup(
  ctx: ExtensionContext,
  paths: SetupPaths = defaultSetupPaths(),
): Promise<SetupResult | undefined> {
  if (!ctx.hasUI) {
    ctx.ui.notify("Run /better-auto setup in the Pi TUI to enter a key.", "warning");
    return undefined;
  }

  const models = ctx.modelRegistry.getModelsOfType("classifier");
  const choices = classifierChoices(models);
  const labels = choices.map((name) => {
    const { provider } = parseModelName(name);
    return labelChoice(name, keyStatus(provider, { authPath: paths.authPath, env: paths.env }));
  });
  const picked = await ctx.ui.select("Classifier for better-auto", labels);
  if (!picked) return undefined;
  const index = labels.indexOf(picked);
  const classifierModel = index >= 0 ? choices[index]! : DEFAULT_CLASSIFIER;
  const { provider } = parseModelName(classifierModel);
  const existing = keyStatus(provider, { authPath: paths.authPath, env: paths.env });

  let wroteKey = false;
  if (existing.set) {
    const keep = await ctx.ui.confirm(
      "Keep existing key?",
      `${provider} already has a key (${existing.source === "environment" ? "environment" : "Pi auth.json"}). Keep it?`,
    );
    if (keep === false) {
      const entered = await promptForKey(ctx, provider);
      if (entered === undefined) return undefined;
      persistKey(provider, entered, paths);
      wroteKey = true;
    }
  } else {
    const entered = await promptForKey(ctx, provider);
    if (entered === undefined) return undefined;
    persistKey(provider, entered, paths);
    wroteKey = true;
  }

  const prefs = mergePrefs(loadPrefs(paths.prefsPath), { classifierModel });
  savePrefs(prefs, paths.prefsPath);
  await ctx.modelRegistry.refresh?.();
  const key = keyStatus(provider, { authPath: paths.authPath, env: paths.env });
  return { classifierModel, key, wroteKey };
}

async function promptForKey(ctx: ExtensionContext, provider: string): Promise<string | undefined> {
  if (ctx.mode !== "tui" && ctx.mode !== "rpc") {
    ctx.ui.notify(`Open the Pi TUI and run /better-auto setup, or /login ${provider}.`, "warning");
    return undefined;
  }
  const entered = await promptSecret(
    {
      custom: (factory, options) => ctx.ui.custom(factory as never, options as never),
    },
    `API key for ${provider} (hidden)`,
  );
  return entered?.trim() ? entered.trim() : undefined;
}

function persistKey(provider: string, key: string, paths: SetupPaths): void {
  writeApiKey(provider, key, paths.authPath);
  applyKeyToProcess(provider, key, paths.env ?? process.env);
}

export async function promptFirstRun(
  ctx: ExtensionContext,
): Promise<FirstRunChoice | undefined> {
  if (ctx.mode !== "tui" && ctx.mode !== "rpc") return "skip";
  return ctx.ui.custom(
    (_tui, theme, keybindings, done: (value: FirstRunChoice | undefined) => void) => {
      return {
        render(width: number) {
          const plain = renderFirstRun(width);
          return [
            theme.fg("accent", plain[0] ?? ""),
            ...plain.slice(1, -3),
            theme.fg("dim", plain.at(-3) ?? ""),
            theme.fg("dim", plain.at(-2) ?? ""),
            theme.fg("dim", plain.at(-1) ?? ""),
          ];
        },
        handleInput(data: string) {
          const named = keybindings.matches(data, "tui.select.cancel")
            ? "skip"
            : keybindings.matches(data, "tui.select.confirm")
              ? "setup"
              : firstRunKey(data);
          if (named) done(named);
        },
        invalidate() {},
      };
    },
    { overlay: true, blocked: { kind: "question", message: "Set a classifier key?" } },
  );
}
