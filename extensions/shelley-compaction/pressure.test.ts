// node --test pressure.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { applyCompaction, pressureRecord, type Item } from "./core.ts";

const user = (id: string, content: string): Item => ({
  id, from: id, to: id, message: { role: "user", content, timestamp: 0 },
});
const recent = user("recent", "x".repeat(84_000));
function exchange(id: string, prose = false): Item[] {
  const call = { type: "toolCall", id, name: "exec", arguments: {} };
  return [
    { ...user(id, ""), message: { role: "assistant",
      content: prose ? [{ type: "text", text: "Decision" }, call] : [call] } as Item["message"] },
    { ...user(id + "out", ""), message: { role: "toolResult", toolCallId: id,
      toolName: "exec", content: [{ type: "text", text: "x".repeat(48_000) }], isError: false, timestamp: 0 } },
  ];
}

test("archive complete old tool batches within range limits; preserve instructions, prose and recent work", () => {
  const items = [user("task", "rules"), ...exchange("a"), ...exchange("b"),
    ...exchange("c", true), recent, ...exchange("d")];
  const record = pressureRecord(items, "s")!;
  assert.deepEqual(record.squishes.map(r => [r.from, r.to]), [["a", "aout"], ["b", "bout"]]);
  const after = applyCompaction(items, JSON.parse(JSON.stringify(record)), "s", "r");
  assert.deepEqual(after.filter(i => !i.note), [items[0], ...items.slice(5)]);
  assert.equal(pressureRecord(after, "s"), undefined);
});

test("do not archive an unmatched call or a mismatched tool result", () => {
  const [call] = exchange("x"), [, result] = exchange("y");
  assert.equal(pressureRecord([call, result, recent], "s"), undefined);
});

test("discard bulky reminders without losing the latest short reminder", () => {
  const stale = { ...user("old", "index".repeat(300)), nudge: true };
  const hint = { ...user("new", "compact"), nudge: true };
  const items = [stale, hint, recent];
  const record = pressureRecord(items, "s")!;
  assert.deepEqual(applyCompaction(items, record, "s", "r"), [hint, recent]);
});
