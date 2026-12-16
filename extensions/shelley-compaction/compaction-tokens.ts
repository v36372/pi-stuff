// Adapted from Shelley server/context_estimate.go, llm/ant/ant.go and llm/oai/oai.go.
// Copyright 2026 Bold Software, Inc. Apache-2.0. See core.ts for revision.
import type { Tool } from "@earendil-works/pi-ai";
import type { ConversationMessage, Item } from "./core.ts";

/** Shelley measures UTF-8 bytes per token. Unknown tokenizers use Pi's fallback. */
export function modelCharsPerToken(model?: { provider: string; id: string }): number {
  if (!model) return 4;
  const id = model.id.toLowerCase();
  if (/(?:^|\/)gpt-/.test(id) || /^openai(?:-codex)?(?:-\d+)?$/.test(model.provider)) return 3.61;
  if (!/(?:^|[^a-z0-9])claude\b/.test(id) && model.provider !== "anthropic") return 4;
  const version = id.match(/\b(opus|sonnet|haiku|fable)\W+(\d{1,3})\b(?:\W+(\d{1,3})\b)?/);
  if (!version) return 2.94;
  const [, family, major, minor = "0"] = version;
  const newer = family === "fable" || Number(major) >= 5 || (family === "opus" && Number(major) === 4 && Number(minor) >= 7);
  return newer ? 2.32 : 2.94;
}

/** System prompt and tool schemas count towards context size but not the protected recent history. */
export function contextOverhead(prompt: string, tools: readonly Tool[], charsPerToken: number): number {
  let tokens = Math.ceil(Buffer.byteLength(prompt) / charsPerToken);
  for (const tool of tools) {
    const bytes = Buffer.byteLength(tool.name) + Buffer.byteLength(tool.description) + Buffer.byteLength(JSON.stringify(tool.parameters));
    tokens += Math.ceil(bytes / charsPerToken);
  }
  return tokens;
}

/** Estimate one message, charging a flat 1,200 tokens per image instead of counting base64. */
export function estimateTokens(message: ConversationMessage, charsPerToken = 4): number {
  if (typeof message.content === "string") return Math.ceil(Buffer.byteLength(message.content) / charsPerToken);
  let bytes = 0, images = 0;
  for (const c of message.content) {
    switch (c.type) {
      case "text": bytes += Buffer.byteLength(c.text); break;
      case "thinking": bytes += Buffer.byteLength(c.thinking); break;
      case "image": images++; break;
      case "toolCall": bytes += Buffer.byteLength(c.name) + Buffer.byteLength(JSON.stringify(c.arguments)); break;
    }
  }
  return Math.ceil(bytes / charsPerToken) + images * 1200;
}

/** Sum estimated history tokens, rounding each message separately like Shelley. */
export function itemTokens(items: Item[], charsPerToken = 4): number {
  return items.reduce((total, it) => total + estimateTokens(it.message, charsPerToken), 0);
}
