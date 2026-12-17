// Portions adapted from Shelley, Copyright 2026 Bold Software, Inc.
// https://github.com/boldsoftware/shelley/tree/f282d3873c04c7ad3a46745c78214cb81aa1cf3c
// Licensed under Apache-2.0: https://www.apache.org/licenses/LICENSE-2.0
// Translated Go algorithm and prompts to TypeScript; adapted storage, message
// envelopes, IDs, lifecycle, and original-message retrieval to Pi's extension API.
// Source: server/compact_in_place.go, server/inplace_compaction.go,
// server/context_estimate.go, server/idle_compaction.go, server/idle_nudge_prompt.txt,
// db/inplace_compaction.go, and claudetool/compact_in_place.go.
import type { Message, Usage } from "@earendil-works/pi-ai";
import { estimateTokens, itemTokens } from "./compaction-tokens.ts";
import {
  collapseSplitPlan, isTrimmedOutput, itemCalls as calls, KEEP_RECENT, recentStart, selectionRows, splitsToolPair,
} from "./compaction-rows.ts";
export { estimateTokens, itemTokens, recentStart, calls, KEEP_RECENT };
export { splitRows } from "./compaction-rows.ts";

export const TOOL = "compact_in_place";
export const RECORD = "shelley.compaction";
export const NUDGE = "shelley.context-nudge";
const TARGET_COLLAPSE = 20_000;
export const NUDGE_AT = 200_000;
export const NUDGE_STEP = 50_000;
const IDLE_MIN_TOKENS = 50_000;
const IDLE_MIN_GROWTH = 20_000;
export type ConversationMessage = Exclude<Message, { role: "system" }>;
export interface Item {
  from: string;
  to: string;
  id: string;
  message: ConversationMessage;
  note?: string;
  task?: boolean;
  workspaceMove?: boolean;
  nudge?: boolean;
}
export interface Input {
  action: "index" | "compact" | "skip";
  trim?: string[];
  collapse?: { from: string; to: string; note: string }[];
}
export interface Compaction {
  trims: { entryId: string; toolUseId: string }[];
  squishes: { from: string; to: string; summary: string }[];
  hiddenEntryIds: string[];
  hiddenToolUseIds: string[];
}
export const retryGuidance = "Nothing was compacted; fix only the reported problems and send the whole request again. Preserve existing notes verbatim unless a note itself is invalid or a corrected range changes what it must summarize. Do not shorten notes to fix IDs or ranges.";
export const indexGuidance = `Look for dead ends, out-of-date tool outputs (superseded file reads, old
build and test logs), side quests and finished subprojects. Collapse each into
a short note that keeps what still matters: decisions, findings, paths,
commands, ids. Write readable sentences or bullets with normal whitespace.
Keep words, numbers, and units clearly separated. Shorten by dropping obsolete
details, not by removing spaces or joining words.
Trim tool outputs you no longer need. Big tool inputs and
outputs are most of the context, so focus there. Compacting only a little is
fine; when unsure, leave it. Originals stay retrievable by session_id and
entry_id with read_compacted.

Then call compact_in_place with action "compact": trim lists ids of rows whose
tool outputs you no longer need; collapse lists {from, to, note} ranges of ids
from the table. Aim for ranges of ~${TARGET_COLLAPSE / 1000}k tokens or less. This is a suggestion,
not a hard limit: keep a larger coherent range together when useful.
Never split an indivisible tool exchange. Trim unneeded outputs first.
Leave rows without both start/end flags out of collapse. If they interrupt a
range, use the auto-split plan and write fresh notes for the compact ranges.
Rows marked * include messages from the user or the parent and notes
and summaries from earlier compactions: they carry the task and its rules. A
range may cover them, but its note must keep what of them still matters:
requests, preferences, corrections, open questions.`;

const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const blocks = (m: ConversationMessage) => typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : m.content;
const isOutput = (it: Item) => it.message.role === "toolResult";
export const noteText = (session: string, from: string, to: string, summary: string) => `[Messages compacted: session_id ${session} entry_id ${from}-${to}. Summary:]\n${summary}`;
export const trimmedText = (session: string, id: string) => `[Tool output compacted: session_id ${session} entry_id ${id}]`;

export function evidence(items: Item[]): Pick<Compaction, "hiddenEntryIds" | "hiddenToolUseIds"> {
  const results = new Set(items.flatMap(it => it.message.role === "toolResult" ? [it.message.toolCallId] : []));
  return {
    hiddenEntryIds: items.filter(it => it.nudge).map(it => it.from),
    hiddenToolUseIds: items.flatMap(calls).filter(c => c.name === TOOL && results.has(c.id)).map(c => c.id),
  };
}

export function hideItems(items: Item[], entryIds: string[], toolUseIds: string[]): Item[] {
  let out = items.slice();
  for (const id of entryIds) {
    const i = out.findIndex(it => it.note === undefined && it.from === id);
    if (i < 0) throw new Error(`hide: no message with entry id ${id} in context`);
    out.splice(i, 1);
  }
  for (const id of toolUseIds) {
    let found = 0;
    out = out.flatMap(it => {
      const m = it.message;
      if (m.role === "toolResult" && m.toolCallId === id) { found++; return []; }
      if (m.role !== "assistant" || !calls(it).some(c => c.id === id)) return [it];
      found++;
      const content = m.content.filter(c => c.type !== "toolCall" || c.id !== id);
      // Shelley drops an assistant message left without a tool call, including its text.
      return content.some(c => c.type === "toolCall") ? [{ ...it, message: { ...m, content } }] : [];
    });
    if (found !== 2) throw new Error(`hide: tool call ${id} and its result are not both in context`);
  }
  return out;
}

export function compactionView(history: Item[]): Item[] {
  const e = evidence(history);
  return hideItems(history, e.hiddenEntryIds, e.hiddenToolUseIds).flatMap(it => {
    const m = it.message;
    if (m.role !== "assistant" || !calls(it).some(c => c.name === TOOL)) return [it];
    const content = m.content.filter(c => c.type !== "toolCall" || c.name !== TOOL);
    return content.some(c => c.type === "toolCall") ? [{ ...it, message: { ...m, content } }] : [];
  });
}

/** Exclude compaction receipts, nudges and protected recent messages from idle growth. */
export function idleCompactionSize(history: Item[], charsPerToken: number, lastAttempt: number) {
  const view = compactionView(history);
  const recent = recentStart(view, KEEP_RECENT, charsPerToken);
  const compactable = itemTokens(view.slice(0, recent), charsPerToken);
  const eligible = itemTokens(view, charsPerToken) >= IDLE_MIN_TOKENS && compactable >= lastAttempt + IDLE_MIN_GROWTH;
  return { compactable, eligible };
}

/** Validate the whole selection before returning a record; no partial retries. */
export function buildCompaction(history: Item[], input: Input, keep = KEEP_RECENT, charsPerToken = 4): Compaction {
  const c: Compaction = { trims: [], squishes: [], hiddenEntryIds: [], hiddenToolUseIds: [] };
  if (input.action === "skip") {
    if (input.trim?.length || input.collapse?.length) throw new Error("skip compacts nothing: leave out trim and collapse");
    return c;
  }
  if (!input.trim?.length && !input.collapse?.length) throw new Error("nothing to compact: give trim and/or collapse, or skip");
  const items = compactionView(history);
  const { rows, recentRow: recent } = selectionRows(history, items, recentStart(items, keep, charsPerToken));
  const problems: string[] = [], trimmed: number[] = [];
  const spans: { i: number; j: number }[] = [];
  const index = (id: string) => rows.findIndex(row => row.id === id);
  for (const id of input.trim ?? []) {
    const r = index(id);
    let problem: string | undefined;
    if (r < 0) problem = "unknown id; use ids from the index";
    else if (r >= recent) problem = `in the recent part (from ${rows[recent].id} on), which is kept as is; select only indexed rows`;
    else if (trimmed.includes(r)) problem = "listed twice";
    else if (!rows[r].items.some(isOutput)) problem = "has no tool output";
    else if (!rows[r].trims.length) problem = "already trimmed or protected";
    if (problem) problems.push(`trim ${id}: ${problem}`);
    else { trimmed.push(r); c.trims.push(...rows[r].trims); }
  }
  for (const col of input.collapse ?? []) {
    const i = index(col.from), j = index(col.to);
    const problem = (s: string) => problems.push(`collapse ${col.from}-${col.to}: ${s}`);
    if (i < 0 || j < 0) { problem("unknown id; use ids from the index"); continue; }
    if (j < i) { problem("from comes after to"); continue; }
    const selected = rows.slice(i, j + 1);
    const plan = collapseSplitPlan(selected);
    if (plan) {
      problem(j >= recent ? `reaches into the recent part (from ${rows[recent].id} on), which is kept as is; ${plan}`
        : `contains rows that must stay out of collapse; ${plan}`);
      continue;
    }
    if (spans.some(s => i <= s.j && s.i <= j)) { problem("overlaps another collapse"); continue; }
    spans.push({ i, j });
    const tokens = selected.reduce((n, row) => n + itemTokens(row.items, charsPerToken), 0);
    if (!col.note.trim()) { problem("note is empty"); continue; }
    // Upstream compares notes at four bytes/token even for measured model tokenizers.
    const noteTokens = Math.ceil(bytes(col.note) / 4);
    if (noteTokens >= tokens) { problem(`note is not shorter than the ~${tokens} tokens it replaces (note ~${noteTokens} tokens)`); continue; }
    c.squishes.push({ from: rows[i].items[0].from, to: rows[j].items.at(-1)!.to, summary: col.note });
  }
  if (problems.length === 1) throw new Error(`${problems[0]}. ${retryGuidance}`);
  if (problems.length > 1) throw new Error(`${problems.length} problems:\n- ${problems.join("\n- ")}\n\n${retryGuidance}`);
  c.squishes.sort((a, b) => items.findIndex(it => it.from === a.from) - items.findIndex(it => it.from === b.from));
  return c;
}

export function applyCompaction(items: Item[], c: Compaction, session: string, recordId: string): Item[] {
  let out = items.slice();
  for (const t of c.trims) {
    const i = out.findIndex(it => it.note === undefined && it.from === t.entryId);
    if (i < 0) throw new Error(`trim: no message with entry id ${t.entryId} in context`);
    const m = out[i].message;
    if (m.role !== "toolResult" || m.toolCallId !== t.toolUseId) throw new Error(`trim: message ${t.entryId} has no tool result for ${t.toolUseId}`);
    out[i] = { ...out[i], message: { ...m, content: [{ type: "text", text: trimmedText(session, t.entryId) }] } };
  }
  for (const [n, s] of c.squishes.entries()) {
    const i = out.findIndex(it => it.from === s.from), j = out.findIndex(it => it.to === s.to);
    if (i < 0 || j < i) throw new Error(`squish: range ${s.from}-${s.to} does not align with messages in context`);
    if (splitsToolPair(out, i, j)) throw new Error(`squish: range ${s.from}-${s.to} splits a tool call from its result`);
    if (isOutput(out[i])) throw new Error(`squish: range ${s.from}-${s.to} starts with a tool result whose tool use precedes it`);
    if (calls(out[j]).length) throw new Error(`squish: range ${s.from}-${s.to} ends with a tool use whose result follows it`);
    out.splice(i, j - i + 1, {
      from: s.from, to: s.to, id: `s${recordId}.${n}`, note: s.summary, task: true,
      message: { role: "user", content: [{ type: "text", text: noteText(session, s.from, s.to, s.summary) }], timestamp: out[i].message.timestamp },
    });
  }
  return hideItems(out, c.hiddenEntryIds, c.hiddenToolUseIds);
}

// Under pressure, archive only complete, older tool exchanges without prose.
export function pressureRecord(history: Item[], session: string, charsPerToken = 4): Compaction | undefined {
  const last = history.at(-1)?.message;
  if (last?.role === "toolResult" && last.toolName === TOOL && !last.isError &&
      last.content.some(b => b.type === "text" && b.text.startsWith("## Index"))) return;
  const items = compactionView(history);
  const { rows, recentRow } = selectionRows(history, items, recentStart(items, KEEP_RECENT, charsPerToken));
  const collapse: NonNullable<Input["collapse"]> = [];
  let start = 0, tokens = 0;
  const flush = (end: number) => {
    if (tokens > 100) collapse.push({
      from: rows[start].id, to: rows[end - 1].id,
      note: `Archived ${end - start} older tool exchanges under context pressure. Use read_compacted for original commands and results.`,
    });
    start = end;
    tokens = 0;
  };
  for (let i = 0; i < recentRow; i++) {
    const row = rows[i].items, first = row[0], tools = calls(first);
    const ids = new Set(tools.map(c => c.id));
    const complete = ids.size > 0 && ids.size === tools.length && row.length === ids.size + 1 &&
      row.slice(1).every(it => it.message.role === "toolResult" && ids.delete(it.message.toolCallId));
    if (!rows[i].collapsible || !complete || blocks(first.message).some(b => b.type !== "thinking" && b.type !== "toolCall")) {
      flush(i);
      start = i + 1;
      continue;
    }
    const size = itemTokens(row, charsPerToken);
    if (tokens + size > TARGET_COLLAPSE) flush(i);
    tokens += size;
  }
  flush(recentRow);
  if (collapse.length) return prepareRecord(history, { action: "compact", collapse }, session, KEEP_RECENT, charsPerToken);
  const stale = history.filter(it => it.nudge && estimateTokens(it.message, charsPerToken) > 100);
  if (stale.length) return { trims: [], squishes: [], hiddenEntryIds: stale.map(it => it.from), hiddenToolUseIds: [] };
}

export function prepareRecord(history: Item[], input: Input, session: string, keep = KEEP_RECENT, charsPerToken = 4): Compaction {
  const c = buildCompaction(history, input, keep, charsPerToken);
  Object.assign(c, evidence(applyCompaction(history, c, session, "preview")));
  applyCompaction(history, c, session, "preview");
  return c;
}

function quoteStart(s: string): string {
  const runes = Array.from(s.trim().replace(/\s+/gu, " "));
  return `"${runes.slice(0, 60).join("")}${runes.length > 60 ? "…" : ""}"`;
}
function readableInput(input: Record<string, unknown>): string {
  return Object.entries(input).flatMap(([k, v]) => typeof v === "string" ? (v ? [v] : []) : typeof v === "number" || typeof v === "boolean" ? [`${k}=${v}`] : []).join(" ");
}
function describeRow(row: Item[], names: Map<string, string>, charsPerToken: number): string {
  if (row[0].note !== undefined) return `note ${quoteStart(row[0].note)}`;
  const outputs = new Map(row.flatMap(it => it.message.role === "toolResult" ? [[it.message.toolCallId, isTrimmedOutput(it) ? "→ trimmed" : `→ ${estimateTokens(it.message, charsPerToken)}`] as const] : []));
  const called = new Set<string>(), parts: string[] = [];
  for (const it of row) {
    if (it.message.role === "toolResult") {
      if (!called.has(it.message.toolCallId)) parts.push(`${names.get(it.message.toolCallId) ?? "tool"} output ${outputs.get(it.message.toolCallId)}`);
      continue;
    }
    for (const c of blocks(it.message)) {
      switch (c.type) {
        case "text": parts.push(`text ${quoteStart(c.text)}`); break;
        case "image": parts.push("image"); break;
        case "thinking": parts.push("thinking"); break;
        case "toolCall": {
          called.add(c.id);
          const input = readableInput(c.arguments);
          parts.push(`${c.name}${input ? ` ${quoteStart(input)}` : ""} ${outputs.get(c.id) ?? "→ no output"}`);
          break;
        }
      }
    }
  }
  return parts.join(", ");
}

const allRecent = "All of it is recent, so nothing can be compacted yet.";

// Only trust a nudge or the output of our own tool, never index-like prose in chat.
function earlierIndexRecentPart(history: Item[]): string | undefined {
  const results = new Set(evidence(history).hiddenToolUseIds);
  for (let i = history.length - 1; i >= 0; i--) {
    const it = history[i];
    if (!it.nudge && !(it.message.role === "toolResult" && results.has(it.message.toolCallId))) continue;
    for (const c of blocks(it.message)) {
      if (c.type !== "text") continue;
      // Pre-upgrade indexes used different row IDs, no selection flags and a hard cap.
      if (/^## Index\n\n\d+ messages, ~\d+ tokens\./m.test(c.text)) return;
      const match = /^The recent part, from (\S+) on /m.exec(c.text);
      if (match) return match[1];
      if (c.text.includes(`\n${allRecent}\n`)) return "";
    }
  }
}

/** List only newly eligible rows while a previous index remains in the projected context. */
export function compactIndex(history: Item[], keep = KEEP_RECENT, charsPerToken = 4, overhead = 0): string {
  const items = compactionView(history), recent = recentStart(items, keep, charsPerToken);
  const { rows, recentRow } = selectionRows(history, items, recent);
  const earlier = earlierIndexRecentPart(history);
  const listed = earlier === "" ? 0 : rows.findIndex(row => row.id === earlier);
  const update = listed >= 0;
  const total = itemTokens(items, charsPerToken);
  let result = update ? "## Index update\n\n" : "## Index\n\n";
  result += `The context is ~${overhead + total} tokens: ~${overhead} of system prompt and tools, and ${items.length} messages of ~${total} tokens.\n`;
  if (!recent) return result + `${allRecent}\n`;
  result += `The recent part, from ${rows[recentRow].id} on (${items.length - recent} messages, ~${itemTokens(items.slice(recent), charsPerToken)} tokens), is kept as is and not listed.\n`;
  const last = rows.findLast(row => row.collapsible);
  result += last ? `The last collapsible row is ${last.id}; do not select the protected recent rows.\n\n`
    : "No older rows can be collapsed; outputs marked trim can still be trimmed.\n\n";
  if (update && listed >= recentRow) return result + "The latest index above still applies; no rows have left the recent part since.\n";
  if (update && earlier) {
    result += "The latest index above still applies, with its guidance. These rows have left the recent part since:\n\n";
  } else {
    result += `${indexGuidance}\n\nOne row per message, oldest first, except that calls, their results, and
intervening messages share one indivisible row. id is the entry_id
(of the call, for an adjacent pair), first..last for a larger group, or s<n>.<i>
for a note from an earlier compaction. tokens are estimated; → N gives the
tokens of a call's output, or says it is trimmed or missing.
select lists eligible range boundaries (start/end) and outputs to trim.
Copy exact row IDs, not output entry IDs or IDs from before a compaction.
Every row in a collapse range must be marked start,end; never cross a kept row.
Only trim rows marked trim; already-trimmed outputs need no further work.\n\n`;
  }
  const shown = rows.slice(Math.max(0, listed), recentRow);
  const names = new Map(items.flatMap(calls).map(call => [call.id, call.name]));
  const table = [["id", "role", "tokens", "select", "content"], ...shown.map(({ id, items: row, collapsible, trims }) => {
    const role = row[0].note !== undefined ? "note" : row[0].message.role === "assistant" ? "assistant" : "user";
    const task = row.some(it => it.task ?? it.message.role === "user");
    const flags = [collapsible && "start,end", trims.length > 0 && "trim"].filter(Boolean).join(",");
    return [id, role + (task ? "*" : ""), String(itemTokens(row, charsPerToken)), flags || "-", describeRow(row, names, charsPerToken)];
  })];
  const widths = [0, 1, 2, 3].map(i => table.reduce((max, row) => Math.max(max, row[i].length), 0));
  const body = table.map(row => row.map((s, i) => i < 4 ? s.padEnd(widths[i] + 2) : s).join("")).join("\n");
  const plan = collapseSplitPlan(shown);
  return result + "```\n" + body + "\n```\n" + (plan ? `\n${plan}\n` : "");
}

export function contextTokens(u: Usage): number { return u.input + u.output + u.cacheRead + u.cacheWrite; }
export class ContextNudger {
  level: number;
  tokens: number;
  readonly at: number;
  constructor(at = NUDGE_AT, tokens = 0, thresholdChanged = false) {
    this.at = at;
    this.tokens = tokens;
    this.level = thresholdChanged ? -1 : this.levelOf(tokens);
  }
  private levelOf(n: number) { return n < this.at ? -1 : Math.floor((n - this.at) / NUDGE_STEP); }
  observe(u: Usage) { const n = contextTokens(u); if (n) this.tokens = n; }
  take(): string | undefined {
    const level = this.levelOf(this.tokens), due = level > this.level;
    this.level = level;
    return due ? `Context is ${Math.floor((this.tokens + 5000) / 10000) * 10}k.` : undefined;
  }
}
