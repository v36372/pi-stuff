import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { getKeybindings, isKeyRelease, type TuiAltScreen, type TuiMainScreen } from "@earendil-works/pi-tui";
import { BRIEF_MARK, buildBriefTask, buildHelperTask, HELPER_ENV, helperModelArgs, helperToolBlock, parseMarkedPrompt } from "../better.ts";
import { askHelper, Cancelled, HelperProgress, SHUTDOWN } from "./helper-run.ts";

const WIDGET = "better";
const BRIEF_STATUS = "better-briefs";

const promptCompletions = (prefix: string) =>
  prefix.trim() ? null : [{ value: "", label: "<prompt>", description: "The prompt to deepen. Leave it out to deepen the task in progress." }];

function lastAssistantText(entries: readonly SessionEntry[]): string {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const text = entry.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n").trim();
    if (text) return text;
  }
  return "";
}

function failed(ctx: ExtensionContext, command: string, error: unknown): void {
  const message = `/${command} failed: ${error instanceof Error ? error.message : String(error)}`;
  if (!ctx.hasUI) throw new Error(message, { cause: error });
  ctx.ui.notify(message, "error");
}

function handOver(pi: ExtensionAPI, ctx: ExtensionContext, prompt: string, posted = prompt): void {
  if (ctx.mode !== "tui") {
    pi.sendMessage({ customType: "better", content: posted, display: true });
    return;
  }
  const draft = ctx.ui.getEditorText().trim();
  ctx.ui.setEditorText(draft ? `${prompt}\n\n${draft}` : prompt);
  ctx.ui.notify(`The improved prompt is in your input box${draft ? ", above the draft you'd typed" : ""}. Edit it, then press Enter to send.`, "info");
}

/** Original pi-better commands, kept as an opt-in depth rewrite. Automatic intercept does not need them. */
export function registerBetterCommands(pi: ExtensionAPI): void {
  const helper = () => readFileSync(new URL("../helper.md", import.meta.url), "utf8");
  const briefCheck = () => readFileSync(new URL("../brief.md", import.meta.url), "utf8");
  let helperRun: AbortController | undefined;
  const briefRuns = new AbortController();
  let briefsChecking = 0;
  let boomerangRunning = false;

  if (process.env[HELPER_ENV]) {
    pi.on("tool_call", (event) => helperToolBlock(event.toolName, pi.getActiveTools()));
  } else {
    pi.on("tool_call", async (event, ctx) => {
      const input = event.input as { agent?: unknown; task?: unknown; cwd?: unknown; action?: unknown; resume?: unknown };
      const single = event.toolName === "subagent" && typeof input.agent === "string" && input.action === undefined;
      if (!(single || event.toolName === "subagent_launch") || input.resume !== undefined) return;
      if (typeof input.task !== "string" || !BRIEF_MARK.test(input.task)) return;
      const brief = input.task.replace(BRIEF_MARK, "").trim();
      if (!brief) throw new Error("A /better subagent brief needs the brief after /better.");
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, briefRuns.signal]) : briefRuns.signal;
      const sessionFile = ctx.sessionManager.getSessionFile();
      const fork = sessionFile !== undefined && existsSync(sessionFile) ? sessionFile : undefined;
      const showCount = () =>
        ctx.ui.setStatus(BRIEF_STATUS, briefsChecking ? `/better is checking ${briefsChecking} subagent brief${briefsChecking === 1 ? "" : "s"}` : undefined);
      briefsChecking++;
      showCount();
      try {
        const modelArgs = helperModelArgs((pi.getSettings() as { better?: unknown }).better, ctx.model && `${ctx.model.provider}/${ctx.model.id}`, ctx.thinkingLevel);
        const cwd = typeof input.cwd === "string" ? resolve(ctx.cwd, input.cwd) : ctx.cwd;
        const reply = await askHelper(cwd, fork, modelArgs, buildBriefTask(briefCheck(), brief), signal, () => {});
        const checked = parseMarkedPrompt(reply);
        pi.appendEntry("better", { prompt: brief, improved: checked, reply, subagent: true });
        input.task = checked;
      } catch (error) {
        if (error instanceof Cancelled) throw new Error("/better was cancelled, so the subagent didn't start.");
        throw new Error(`/better couldn't check this subagent brief, so the subagent didn't start: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        briefsChecking--;
        if (briefRuns.signal.reason !== SHUTDOWN) showCount();
      }
    });
  }

  pi.on("session_shutdown", (_event, ctx) => {
    briefRuns.abort(SHUTDOWN);
    if (!helperRun) return;
    helperRun.abort(SHUTDOWN);
    ctx.ui.setWidget(WIDGET, undefined);
  });

  pi.registerCommand("better", {
    description: "Optional: deepen a prompt with the original read-only helper. Automatic intercept already rewrites on Enter.",
    getArgumentCompletions: promptCompletions,
    handler: async (args, ctx) => {
      const prompt = args.trim();
      const sessionFile = ctx.sessionManager.getSessionFile();
      const fork = sessionFile !== undefined && existsSync(sessionFile) ? sessionFile : undefined;
      if (!prompt && !fork) {
        ctx.ui.notify("/better has no task to deepen yet; give it a prompt: /better <prompt>", "error");
        return;
      }
      if (helperRun) {
        const key = ctx.mode === "tui" && getKeybindings().getKeys("app.interrupt")[0];
        ctx.ui.notify(`/better is already running; ${key || "/better-cancel"} stops it.`, "error");
        return;
      }
      let modelArgs: string[];
      try {
        const chatModel = ctx.model && `${ctx.model.provider}/${ctx.model.id}`;
        modelArgs = helperModelArgs((pi.getSettings() as { better?: unknown }).better, chatModel, ctx.thinkingLevel);
      } catch (error) {
        return failed(ctx, "better", error);
      }
      const projectDirs = [ctx.cwd, realpathSync(ctx.cwd)];
      const run = new AbortController();
      helperRun = run;
      let widget: HelperProgress | undefined;
      let stopListening: (() => void) | undefined;
      if (ctx.mode === "tui") {
        const startedAt = Date.now();
        let tui: TuiMainScreen | TuiAltScreen | undefined;
        ctx.ui.setWidget(WIDGET, (ui, theme) => {
          tui = ui as TuiMainScreen | TuiAltScreen;
          return (widget = new HelperProgress(ui, theme, projectDirs, startedAt));
        });
        let swapped = false;
        stopListening = ctx.ui.onTerminalInput((data): undefined => {
          if (swapped || run.signal.aborted || isKeyRelease(data) || !getKeybindings().matches(data, "app.interrupt")) return;
          const editor = tui?.getFocusedComponent() as { onEscape?: () => void } | null | undefined;
          if (!editor || !("actionHandlers" in editor)) return;
          swapped = true;
          const piEscape = editor.onEscape;
          const restore = () => {
            if (swapped) editor.onEscape = piEscape;
            swapped = false;
          };
          editor.onEscape = () => {
            restore();
            run.abort();
          };
          queueMicrotask(restore);
        });
      }
      const finished = (async () => {
        try {
          const reply = await askHelper(ctx.cwd, fork, modelArgs, buildHelperTask(helper(), prompt), run.signal, (event) => widget?.apply(event));
          let improved: string;
          try {
            improved = parseMarkedPrompt(reply);
          } catch (error) {
            pi.appendEntry("better", { prompt, reply });
            const file = join(tmpdir(), `pi-better-reply-${Date.now()}.md`);
            writeFileSync(file, reply);
            throw new Error(`${(error as Error).message} The helper's whole reply is in ${file}`);
          }
          pi.appendEntry("better", { prompt, improved, reply });
          handOver(pi, ctx, improved, reply);
        } catch (error) {
          if (run.signal.reason === SHUTDOWN) return;
          if (error instanceof Cancelled) ctx.ui.notify("/better cancelled; nothing was sent", "info");
          else failed(ctx, "better", error);
        } finally {
          helperRun = undefined;
          stopListening?.();
          if (run.signal.reason !== SHUTDOWN) ctx.ui.setWidget(WIDGET, undefined);
        }
      })();
      if (!ctx.hasUI) await finished;
    },
  });

  pi.registerCommand("better-cancel", {
    description: "Stop the /better helper that's running",
    handler: async (_args, ctx) => {
      if (!helperRun) {
        ctx.ui.notify("No /better is running.", "info");
        return;
      }
      helperRun.abort();
    },
  });

  pi.registerCommand("better-boomerang", {
    description: "Deepen a prompt in this chat, then jump back and put the improved prompt in your input box",
    getArgumentCompletions: promptCompletions,
    handler: async (args, ctx) => {
      const prompt = args.trim();
      if (!prompt && ctx.sessionManager.getBranch().length === 0) {
        ctx.ui.notify("/better-boomerang has no task to deepen yet; give it a prompt: /better-boomerang <prompt>", "error");
        return;
      }
      if (boomerangRunning) {
        ctx.ui.notify("/better-boomerang is already running; wait for it to finish.", "error");
        return;
      }
      boomerangRunning = true;
      try {
        await ctx.waitForIdle();
        const leaf = ctx.sessionManager.getLeafEntry();
        if (!leaf || (leaf.type === "message" && leaf.message.role === "user") || leaf.type === "custom_message") {
          pi.appendEntry("better-boomerang-start", { prompt });
        }
        const branchPoint = ctx.sessionManager.getLeafId()!;
        pi.sendMessage({ customType: "better-boomerang", content: buildHelperTask(helper(), prompt), display: false }, { triggerTurn: true });
        await ctx.waitForIdle();
        const branch = ctx.sessionManager.getBranch();
        const start = branch.findIndex((entry) => entry.id === branchPoint);
        if (start < 0) return failed(ctx, "better-boomerang", new Error("the rewrite's branch point is gone from the session"));
        let improved: string;
        try {
          improved = parseMarkedPrompt(lastAssistantText(branch.slice(start + 1)));
        } catch (error) {
          return failed(ctx, "better-boomerang", error);
        }
        const navigated = await ctx.navigateTree(branchPoint, { summarize: false });
        if (navigated.cancelled) {
          return failed(ctx, "better-boomerang", new Error("another extension cancelled the jump back to where the rewrite started"));
        }
        pi.appendEntry("better", { prompt, inline: true, improved });
        handOver(pi, ctx, improved);
      } finally {
        boomerangRunning = false;
      }
    },
  });
}
