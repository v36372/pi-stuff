// Adapted from Shelley server/compact_in_place.go and server/inplace_compaction.go.
// Copyright 2026 Bold Software, Inc. Apache-2.0. See core.ts for revision.
import type { ToolCall } from "@earendil-works/pi-ai";
import type { Compaction, Item } from "./core.ts";
import { estimateTokens } from "./compaction-tokens.ts";

/** Tool calls in an assistant entry, in their original order. */
export const itemCalls = (it: Item): ToolCall[] => it.message.role === "assistant" ? it.message.content.filter((b): b is ToolCall => b.type === "toolCall") : [];

/** Recognize only the entire trimmed output marker, not a tool quoting its prefix. */
export function isTrimmedOutput(it: Item): boolean {
  const m = it.message;
  return m.role === "toolResult" && m.content.length === 1 && m.content[0].type === "text" &&
    /^\[Tool output compacted: session_id \S+ entry_id \S+\]$/.test(m.content[0].text);
}

function toolPairs(items: Item[]) {
  const pairs = new Map<string, { positions: number[]; call: boolean; result: boolean }>();
  function add(id: string, i: number, call: boolean) {
    const pair = pairs.get(id) ?? { positions: [], call: false, result: false };
    pair.positions.push(i);
    if (call) pair.call = true;
    else pair.result = true;
    pairs.set(id, pair);
  }
  items.forEach((it, i) => {
    for (const call of itemCalls(it)) add(call.id, i, true);
    if (it.message.role === "toolResult") add(it.message.toolCallId, i, false);
  });
  return [...pairs.values()].filter(p => p.call && p.result);
}

/** Replay may replace text inside an exchange, but never only one half of a tool pair. */
export function splitsToolPair(items: Item[], from: number, to: number): boolean {
  return toolPairs(items).some(({ positions }) =>
    positions.some(i => i >= from && i <= to) && positions.some(i => i < from || i > to));
}

// Sweep the intervals of all complete pairs, including overlapping and parallel calls.
function toolPairBoundaries(items: Item[]) {
  const delta = new Int32Array(items.length + 1);
  for (const { positions } of toolPairs(items)) {
    delta[positions[0] + 1]++;
    delta[positions.at(-1)! + 1]--;
  }
  const starts = new Set<string>(), ends = new Set<string>();
  let open = 0;
  items.forEach((it, i) => {
    open += delta[i];
    if (!open) starts.add(it.from);
    if (open + delta[i + 1] === 0) ends.add(it.to);
  });
  return { starts, ends };
}

/** Default recent history budget, excluding the system prompt and tools. */
export const KEEP_RECENT = 20_000;

/** Find Pi's recent cut, then back up if it would split an exchange. */
export function recentStart(items: Item[], keep = KEEP_RECENT, charsPerToken = 4): number {
  let accumulated = 0, cut = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].message.role !== "toolResult") cut = i;
    accumulated += estimateTokens(items[i].message, charsPerToken);
    if (accumulated >= keep && cut >= 0) break;
  }
  if (cut <= 0) return 0;
  const { starts } = toolPairBoundaries(items);
  while (cut > 0 && !starts.has(items[cut].from)) cut--;
  return cut;
}

/** Group each complete exchange with all intervening entries, including user messages. */
export function splitRows(items: Item[], recent: number): { rows: Item[][]; recentRow: number } {
  const { ends } = toolPairBoundaries(items);
  const rows: Item[][] = [];
  const group = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      if (i + 1 < to && !ends.has(items[i].to)) continue;
      rows.push(items.slice(from, i + 1));
      from = i + 1;
    }
  };
  group(0, recent);
  const recentRow = rows.length;
  group(recent, items.length);
  return { rows, recentRow };
}

function rowID(row: Item[]) {
  if (row.length === 1 || (row.length === 2 && itemCalls(row[0]).length && row[1].message.role === "toolResult")) return row[0].id;
  return `${row[0].id}..${row.at(-1)!.id}`;
}

/** Protect successful change_dir results and explicit workspace move notices in new selections. */
export function carriesWorkspaceMove(it: Item): boolean {
  const m = it.message;
  return !!it.workspaceMove || (m.role === "toolResult" && m.toolName === "change_dir" && !m.isError);
}

interface SelectionRow {
  id: string;
  items: Item[];
  collapsible: boolean;
  trims: Compaction["trims"];
}

/** Share the same selection rules between the index and validation, including hidden tool pairs. */
export function selectionRows(history: Item[], view: Item[], recent: number) {
  const { rows, recentRow } = splitRows(view, recent);
  const { starts, ends } = toolPairBoundaries(history);
  const selections = rows.map((items, index): SelectionRow => {
    const first = items[0], last = items.at(-1)!;
    const older = index < recentRow;
    return {
      id: rowID(items), items,
      collapsible: older && first.message.role !== "toolResult" && !itemCalls(last).length &&
        starts.has(first.from) && ends.has(last.to) && !items.some(carriesWorkspaceMove),
      trims: older ? items.flatMap(it => it.message.role === "toolResult" && !isTrimmedOutput(it) && !carriesWorkspaceMove(it)
        ? [{ entryId: it.from, toolUseId: it.message.toolCallId }] : []) : [],
    };
  });
  return { rows: selections, recentRow };
}

/** Suggest fresh ranges within the exact requested bounds; never split or reuse a submitted note. */
export function collapseSplitPlan(rows: SelectionRow[]): string | undefined {
  if (rows.every(row => row.collapsible)) return;
  const lines = ["Auto-split plan (write a fresh note for each chosen compact range; smaller ranges within these are fine):"];
  for (let i = 0; i < rows.length;) {
    const first = rows[i++];
    while (i < rows.length && rows[i].collapsible === first.collapsible) i++;
    lines.push(`  ${first.collapsible ? "compact" : "keep"} ${JSON.stringify({ from: first.id, to: rows[i - 1].id })}`);
  }
  lines.push("Keep rows out of collapse. Only outputs marked trim in the index may still be explicitly trimmed");
  if (!rows.some(row => row.collapsible)) lines.push("No compactable ranges remain; trim eligible outputs or skip");
  return lines.join("\n");
}
