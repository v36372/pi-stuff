import { type ChildProcessByStdio, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Readable } from "node:stream";
import type { JsonAgentSessionEvent, SessionHeader, Theme } from "@earendil-works/pi-coding-agent";
import { getKeybindings, isKeyRelease, Loader, type TUI, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { HELPER_ENV, helperExitError, replyProgress } from "../better.ts";

export const HELPER_TIMEOUT_MS = 20 * 60 * 1000;
export const SHUTDOWN = "session shutdown";

export class Cancelled extends Error {}

type HelperEvent = JsonAgentSessionEvent | SessionHeader;

export function askHelper(
  cwd: string,
  sessionFile: string | undefined,
  modelArgs: string[],
  task: string,
  signal: AbortSignal,
  onEvent: (event: HelperEvent) => void,
): Promise<string> {
  const sessionDir = sessionFile && mkdtempSync(join(tmpdir(), "pi-better-"));
  const cleanUp = () => sessionDir && rmSync(sessionDir, { recursive: true, force: true });
  const args = [
    "--mode",
    "json",
    "-p",
    ...(sessionDir ? ["--fork", sessionFile, "--session-dir", sessionDir] : ["--no-session"]),
    ...modelArgs,
    task,
  ];
  const script = process.argv[1];
  const [command, ...prefix] =
    script && !script.startsWith("/$bunfs/root/") && existsSync(script) ? [process.execPath, script]
    : /^(node|bun)(\.exe)?$/.test(basename(process.execPath).toLowerCase()) ? ["pi"]
    : [process.execPath];
  let child: ChildProcessByStdio<null, Readable, Readable>;
  try {
    child = spawn(command, [...prefix, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, [HELPER_ENV]: "1" },
    });
  } catch (error) {
    cleanUp();
    throw error;
  }
  return new Promise((resolve, reject) => {
    let reply = "";
    let modelError: string | undefined;
    let stderr = "";
    let buffered = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, HELPER_TIMEOUT_MS);
    const onAbort = () => {
      child.kill();
      try {
        cleanUp();
      } catch {}
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (buffered + chunk).split("\n");
      buffered = lines.pop()!;
      for (const line of lines) {
        let event: HelperEvent;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        onEvent(event);
        if (event.type === "message_end" && event.message.role === "assistant") {
          const failedTurn = event.message.stopReason === "error" || event.message.stopReason === "aborted";
          modelError = failedTurn ? event.message.errorMessage || `request ${event.message.stopReason}` : undefined;
          const text = event.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
          if (text.trim()) reply = text;
        }
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const settle = (error?: Error) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      cleanUp();
      if (error) reject(error);
      else resolve(reply);
    };
    child.on("error", (error) => settle(new Error(`Couldn't start pi for the helper: ${error.message}`)));
    child.on("close", (code, exitSignal) => {
      if (signal.aborted) return settle(new Cancelled());
      if (timedOut) return settle(new Error(`The helper timed out after ${HELPER_TIMEOUT_MS / 60_000} minutes`));
      if (code !== 0) return settle(new Error(helperExitError(code, exitSignal, stderr)));
      if (modelError) return settle(new Error(`The helper's model call failed: ${modelError}`));
      if (!reply.trim()) return settle(new Error("The helper finished without replying"));
      settle();
    });
  });
}

function shortPath(path: string, projectDirs: readonly string[]): string {
  for (const dir of projectDirs) {
    if (path === dir) return ".";
    if (path.startsWith(`${dir}/`)) return path.slice(dir.length + 1);
  }
  const home = homedir();
  if (path === home || path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path.startsWith("/") ? basename(path) : path;
}

export function toolLabel(name: string, args: Record<string, unknown> | undefined, projectDirs: readonly string[]): string {
  let label = name;
  if (name === "bash" && typeof args?.command === "string") {
    const parts: string[] = (args.command.match(/(?:'[^']*'|"[^"]*"|(?<!&)&(?!&)|[^'"|;&\n])+/g) ?? []).map((part: string) =>
      part.trim().replace(/^(\w+=\S*\s+)+/, ""),
    );
    const first = parts.find((part) => part && !/^(cd\s|\w+=\S*$)/.test(part)) ?? "";
    label = first.replace(/(?<![\w.~$>:/])\/(?!dev\/)[\w.@+-]+(?:\/[\w.@+-]*)*/g, (path) => shortPath(path, projectDirs));
  } else {
    const path = typeof args?.path === "string" ? shortPath(args.path, projectDirs) : ".";
    const target = path === "." ? args?.pattern : path;
    if (typeof target === "string") label = `${name} ${target}`;
  }
  return label.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim() || name;
}

const ANSWERING = [
  "Working out what a pro would do",
  "Finding the rawest material",
  "Picking the methods and tools",
  "Deciding what would prove it right",
];

export class HelperProgress extends Loader {
  private readonly theme: Theme;
  private readonly projectDirs: readonly string[];
  private readonly startedAt: number;
  private readonly tools: { id: string; label: string; state: "running" | "ok" | "failed" }[] = [];
  private reply = "";

  constructor(tui: TUI, theme: Theme, projectDirs: readonly string[], startedAt: number) {
    super(tui, (cell) => cell, (message) => message, "", { frames: ["▰", "▱"], intervalMs: 400 });
    this.theme = theme;
    this.projectDirs = projectDirs;
    this.startedAt = startedAt;
  }

  apply(event: HelperEvent): void {
    if (event.type === "tool_execution_start") {
      this.tools.push({
        id: event.toolCallId,
        label: toolLabel(event.toolName, event.args as Record<string, unknown>, this.projectDirs),
        state: "running",
      });
    } else if (event.type === "tool_execution_end") {
      const tool = this.tools.find((candidate) => candidate.id === event.toolCallId);
      if (tool) tool.state = event.isError ? "failed" : "ok";
    } else if (event.type === "message_start" && event.message.role === "assistant") {
      this.reply = "";
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      this.reply += event.assistantMessageEvent.delta;
    }
  }

  override render(width: number): string[] {
    const { theme } = this;
    const { answered, writingPrompt } = replyProgress(this.reply);
    const stage = writingPrompt ? 5 : answered;
    const cells = [0, 1, 2, 3, 4, 5].map((i) =>
      i < stage ? theme.fg("accent", "▰") : i === stage ? theme.fg("accent", this.getRenderedIndicator()) : theme.fg("dim", "▱"),
    );
    const meter = ` ${cells.join("")}  `;
    const [full, short] = writingPrompt
      ? [theme.fg("accent", "Writing your improved prompt"), theme.fg("accent", "Writing prompt")]
      : answered
        ? [theme.fg("accent", ANSWERING[answered - 1]) + theme.fg("muted", ` (${answered} of 4)`), theme.fg("accent", "Thinking")]
        : [theme.fg("accent", "Reading your code and files"), theme.fg("accent", "Reading files")];
    const seconds = Math.floor((Date.now() - this.startedAt) / 1000);
    const clock = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
    const key = getKeybindings().getKeys("app.interrupt").join("/");
    const cancel = key ? `${key} cancels` : "/better-cancel";
    const pad = " ".repeat(Math.max(0, "/better-cancel".length - cancel.length));
    const right = `${pad}${theme.fg("muted", clock.padStart(7))}${theme.fg("dim", ` · ${cancel}`)} `;
    const room = width - visibleWidth(right) - 1;
    const left = visibleWidth(meter + full) <= room ? meter + full : truncateToWidth(meter + short, room, "…");
    const top = left + " ".repeat(Math.max(1, room + 1 - visibleWidth(left))) + right;

    const failed = this.tools.filter((tool) => tool.state === "failed").length;
    const count = `${this.tools.length} tool${this.tools.length === 1 ? "" : "s"}${failed ? ` · ${failed} failed` : ""}`;
    const chip = ({ label, state }: (typeof this.tools)[number]) => {
      const text = truncateToWidth(label, 28, "…");
      if (state === "running") return `${theme.fg("muted", "•")} ${text}`;
      return `${state === "ok" ? theme.fg("success", "✓") : theme.fg("error", "✗")} ${theme.fg("muted", text)}`;
    };
    let bottom = `   ${theme.fg("dim", "no tools yet")}`;
    if (this.tools.length) {
      const space = width - 3 - count.length - 3;
      const shown: string[] = [];
      for (let i = this.tools.length - 1; i >= 0; i--) {
        const next = chip(this.tools[i]);
        if (visibleWidth([next, ...shown].join("  ")) > space) break;
        shown.unshift(next);
      }
      const trail = shown.length ? shown.join("  ") : truncateToWidth(chip(this.tools.at(-1)!), Math.max(space, 0), "…");
      bottom = `   ${trail}${" ".repeat(Math.max(1, space + 2 - visibleWidth(trail)))}${theme.fg("dim", count)} `;
    }
    return [truncateToWidth(top, width, "…"), truncateToWidth(bottom, width, "…")];
  }

  dispose(): void {
    this.stop();
  }
}
