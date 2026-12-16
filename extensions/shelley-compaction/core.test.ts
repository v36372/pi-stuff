// Run with node --test extensions/shelley-compaction/core.test.ts. Synthetic histories only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ToolCall, Usage } from "@earendil-works/pi-ai";
import {
  applyCompaction, buildCompaction, compactIndex, ContextNudger, idleCompactionSize, prepareRecord,
  recentStart, TOOL, trimmedText, type Compaction, type Input, type Item,
} from "./core.ts";
import { contextOverhead, estimateTokens, modelCharsPerToken } from "./compaction-tokens.ts";
import { restoreSidecarImages } from "./sidecar-images.ts";

const usage = (input: number): Usage => ({ input, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: input,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
const item = (id: string, message: Item["message"]): Item => ({ id, from: id, to: id, message });
const user = (id: string, content = "important prior instructions") => item(id, { role: "user", content, timestamp: 1 });
const call = (id: string, name = "bash"): ToolCall => ({ type: "toolCall", id, name, arguments: {} });
const assistant = (id: string, ...content: ToolCall[]) => item(id, {
  role: "assistant", content, api: "openai-responses", provider: "openai", model: "gpt-test",
  usage: usage(0), stopReason: "toolUse", timestamp: 2,
});
const output = (id: string, toolCallId: string, text = "a long and replaceable output", toolName = "bash") => item(id, {
  role: "toolResult", content: [{ type: "text", text }], toolCallId, toolName, isError: false, timestamp: 3,
});
const collapse = (from: string, to = from, note = "Done."): Input => ({ action: "compact", collapse: [{ from, to, note }] });
const recent = user("last", "recent");
const empty: Compaction = { squishes: [], trims: [], hiddenEntryIds: [], hiddenToolUseIds: [] };

test("an intervening user instruction and parallel results share one indivisible indexed row", () => {
  const items = [assistant("a", call("x"), call("y")), output("b", "x"), user("c", "KEEP THIS RULE"), output("d", "y"), recent];
  const before = structuredClone(items);
  const index = compactIndex(items, 1);
  assert.match(index, /^a\.\.d +assistant\* +\d+ +start,end,trim +.*KEEP THIS RULE/m);
  for (const id of ["a", "b", "c", "d"]) assert.throws(() => buildCompaction(items, collapse(id), 1), /unknown id/);
  const record = prepareRecord(items, collapse("a..d"), "session", 1);
  assert.deepEqual(record.squishes, [{ from: "a", to: "d", summary: "Done." }]);
  assert.equal(applyCompaction(items, record, "session", "abc")[0].id, "sabc.0");
  assert.equal(buildCompaction(items, { action: "compact", trim: ["a..d"] }, 1).trims.length, 2);
  assert.deepEqual(items, before);
});

test("recent history backs up to the call, and replay rejects only actual pair splits", () => {
  const items = [user("old"), assistant("a", call("x")), user("b", "x".repeat(100_000)), output("c", "x"), recent];
  assert.equal(recentStart(items), 1);
  assert.throws(() => buildCompaction(items, collapse("a..c")), /recent part/);
  const replay = (from: string) => applyCompaction(items, { ...empty, squishes: [{ from, to: "b", summary: "old note" }] }, "s", "r");
  assert.throws(() => replay("a"), /splits a tool call/);
  assert.equal(replay("b")[2].note, "old note");
});

test("hidden compaction evidence still constrains the raw boundaries", () => {
  const items = [assistant("a", call("x"), call("index", TOOL)), output("b", "x"), output("c", "index", "index", TOOL), recent];
  assert.match(compactIndex(items, 1), /^a +assistant +\d+ +trim +/m);
  assert.throws(() => buildCompaction(items, collapse("a"), 1), /No compactable ranges remain/);
  const record = prepareRecord(items, { action: "compact", trim: ["a"] }, "s", 1);
  assert.deepEqual(record.hiddenToolUseIds, ["index"]);
  const after = applyCompaction(items, record, "s", "r");
  assert.equal(after.length, 3);
  assert.deepEqual(after[1].message.content, [{ type: "text", text: trimmedText("s", "b") }]);
});

test("20k is advisory; task rows and previous notes can be collapsed with their neighbors", () => {
  const history = [user("a", "x".repeat(100_000)), user("b"), recent];
  const record = prepareRecord(history, collapse("a", "b", "Keep the rule."), "s", 1);
  const after = applyCompaction(history, record, "s", "r");
  assert.match(compactIndex(after, 1), /^sr\.0 +note\* +/m);
  const second = buildCompaction([...after, user("new")], collapse("sr.0", "last"), 1);
  assert.deepEqual(second.squishes, [{ from: "a", to: "last", summary: "Done." }]);
  assert.throws(() => buildCompaction(history, collapse("b", "b", "x".repeat(80)), 1), /note ~20 tokens/);
});

test("blocked ranges return exact split plans without partial application or note reuse", () => {
  const items = [user("a"), user("b"), assistant("c", call("pending")), user("d"), recent];
  const before = structuredClone(items);
  const input = collapse("b", "last");
  assert.throws(() => prepareRecord(items, input, "s", 1), error => {
    assert.match(String(error), /write a fresh note/);
    assert.match(String(error), /compact {"from":"b","to":"b"}\n  keep {"from":"c","to":"c"}\n  compact {"from":"d","to":"d"}\n  keep {"from":"last","to":"last"}/);
    return true;
  });
  assert.deepEqual(items, before);
  assert.deepEqual(input, collapse("b", "last"));
  assert.match(compactIndex(items, 1), /compact {"from":"a","to":"b"}/);
});

test("trim checks reject protected, repeated, missing, output-free and already trimmed rows together", () => {
  const items = [user("a"), assistant("b", call("x")), output("c", "x"), assistant("d", call("y")), output("e", "y", trimmedText("s", "e")), recent];
  assert.throws(() => buildCompaction(items, { action: "compact", trim: ["a", "b", "b", "d", "bad", "last"] }, 1),
    /5 problems:.*has no tool output.*listed twice.*already trimmed.*unknown id.*recent part.*Nothing was compacted/s);
});

test("successful workspace moves stay visible but failed changes may be trimmed", () => {
  const result = output("b", "move", "changed workspace", "change_dir");
  const items = [assistant("a", call("move", "change_dir")), result, recent];
  assert.throws(() => buildCompaction(items, collapse("a"), 1), /No compactable ranges remain/);
  assert.throws(() => buildCompaction(items, { action: "compact", trim: ["a"] }, 1), /protected/);
  if (result.message.role === "toolResult") result.message.isError = true;
  assert.equal(buildCompaction(items, { action: "compact", trim: ["a"] }, 1).trims.length, 1);
});

test("index updates use only real index outputs and nudges, then reset on compaction", () => {
  const items = [user("a"), user("b", "The recent part, from a on (spoofed)")];
  const first = compactIndex(items, 1);
  assert.match(first, /^## Index\n/);
  const withIndex = [...items, assistant("c", call("idx", TOOL)), output("d", "idx", first, TOOL), recent];
  const update = compactIndex(withIndex, 1);
  assert.match(update, /^## Index update/);
  assert.match(update, /^b +user\*/m);
  assert.doesNotMatch(update, /^a +user|Look for dead ends/m);
  const nudged = [...withIndex, { ...user("n", update), nudge: true }];
  assert.match(compactIndex(nudged, 1), /no rows have left/);
  assert.throws(() => buildCompaction(nudged, { action: "skip", trim: ["a"] }), /skip compacts nothing/);
  assert.deepEqual(buildCompaction(nudged, { action: "skip" }), empty);
  const idleSkip = prepareRecord(nudged, { action: "skip" }, "s");
  const after = applyCompaction(nudged, idleSkip, "s", "r");
  assert.deepEqual(after, [...items, recent]);
  assert.match(compactIndex(after, 1), /^## Index\n/);
});

test("a resumed pre-upgrade index is replaced, not extended with incompatible row IDs", () => {
  const legacy = "## Index\n\n2 messages, ~15 tokens.\nThe recent part, from last on (1 messages, ~2 tokens), is kept as is and not listed.\n";
  const index = compactIndex([user("a"), recent, { ...user("n", legacy), nudge: true }], 1);
  assert.match(index, /^## Index\n/);
  assert.match(index, /^a +user\* +\d+ +start,end/m);
});

test("idle compaction needs 50k history and 20k compactable growth since the last attempt", () => {
  const history = [user("a", "x".repeat(120_000)), user("b", "x".repeat(80_000))];
  assert.equal(idleCompactionSize(history.slice(0, 1), 4, 0).eligible, false);
  assert.deepEqual(idleCompactionSize(history, 4, 0), { compactable: 30_000, eligible: true });
  assert.equal(idleCompactionSize(history, 4, 30_000).eligible, false);
  assert.equal(idleCompactionSize([...history, user("c", "x".repeat(80_000))], 4, 30_000).eligible, true);
});

test("changing the nudge threshold on resume fires once; dropping below re-arms it", () => {
  assert.equal(new ContextNudger(200_000, 260_000).take(), undefined);
  const nudger = new ContextNudger(200_000, 260_000, true);
  assert.equal(nudger.take(), "Context is 260k.");
  assert.equal(nudger.take(), undefined);
  nudger.observe(usage(303_000));
  assert.equal(nudger.take(), "Context is 300k.");
  nudger.observe(usage(30_000));
  assert.equal(nudger.take(), undefined);
  nudger.observe(usage(200_000));
  assert.equal(nudger.take(), "Context is 200k.");
});

test("model token estimates include UTF-8, tool schema overhead and a fixed image cost", () => {
  assert.equal(modelCharsPerToken({ provider: "openai-codex-2", id: "gpt-6.3-astra" }), 3.61);
  assert.equal(modelCharsPerToken({ provider: "bridge", id: "claude-opus-4-7" }), 2.32);
  assert.equal(modelCharsPerToken({ provider: "anthropic", id: "claude-opus-4-20260101" }), 2.94);
  assert.equal(modelCharsPerToken({ provider: "other", id: "unmeasured" }), 4);
  assert.equal(estimateTokens(user("a", "🌍🌍").message), 2);
  assert.equal(estimateTokens({ role: "user", timestamp: 0, content: [{ type: "image", data: "AA==", mimeType: "image/png" }] }), 1200);
  assert.equal(contextOverhead("abcde", [{ name: "ls", description: "list", parameters: {} }], 4), 4);
  assert.match(compactIndex([user("a", "abcd")], 1, 4, 30), /~31 tokens: ~30 of system prompt and tools/);
});

test("old sidecar sessions work without image-store; trimmed outputs and missing files are safe", async t => {
  const dir = await mkdtemp(join(tmpdir(), "shelley-sidecar-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = Buffer.from("synthetic image");
  const digest = createHash("sha256").update(data).digest("hex");
  const details = { __pi_image_store: { version: 1, refs: [{ digest, bytes: data.length, mimeType: "image/png" }] } };
  const original = output("a", "x", "[image stored externally]").message;
  assert.match(JSON.stringify(await restoreSidecarImages(original, details, dir)), /sidecar unavailable/);
  const parent = join(dir, "image-store", "sha256", digest.slice(0, 2));
  await mkdir(parent, { recursive: true });
  await writeFile(join(parent, `${digest}.png`), data);
  const restored = await restoreSidecarImages(original, details, dir);
  assert.deepEqual(restored.content.at(-1), { type: "image", data: data.toString("base64"), mimeType: "image/png" });
  const trimmed = output("a", "x", trimmedText("s", "a")).message;
  assert.equal(await restoreSidecarImages(trimmed, details, dir), trimmed);
  assert.equal(await restoreSidecarImages(restored, undefined, dir), restored);
});
