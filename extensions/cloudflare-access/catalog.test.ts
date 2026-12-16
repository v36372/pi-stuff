import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults, discover, gatewayModelThinking, readState, save, selected } from "./catalog.ts";

const origin = "https://example.org";
test("saves only selected routes privately and rejects stale writes", t => {
  const dir = mkdtempSync(join(tmpdir(), "pi-selection-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "models.json");
  assert.equal(selected(readState(file), origin).length, 7);
  save(file, undefined, origin, defaults.slice(1, 3));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(selected(readState(file), origin), defaults.slice(1, 3));
  assert.throws(() => save(file, undefined, origin, defaults));
  assert.equal(selected(readState(file), "https://other.example.org").length, 7);
});

test("only Gemini 4 Neon and its dated snapshots enable thinking on the Gemini route", () => {
  const neon = "google-ai-studio/gemini-4-neon";
  for (const wire of [neon, "google-ai-studio/gemini-4-neon-20261118"]) {
    assert.deepEqual(gatewayModelThinking("Gemini", wire), {
      reasoning: true, thinkingLevelMap: { off: null, minimal: null, xhigh: "xhigh" },
    });
  }
  assert.deepEqual(gatewayModelThinking("OpenRouter", neon), { reasoning: false });
  assert.deepEqual(gatewayModelThinking("Gemini", neon + "-preview"), { reasoning: false });
  for (const { source, wire } of defaults) {
    assert.deepEqual(gatewayModelThinking(source, wire), { reasoning: false });
  }
});

test("discovery isolates failed lists, qualifies shared IDs and limits compat to Gemini chat", async () => {
  const calls: string[] = [];
  const results = await discover(origin, "session", new AbortController().signal, async (url, init) => {
    const path = String(url);
    const h = new Headers(init?.headers);
    if (init?.redirect === "error" && h.get("cf-access-token") === "session" &&
        h.get("cf-aig-byok-alias") === (path.includes("/compat/") ? "chat" : "default")) calls.push(path);
    if (path.includes("morphllm")) return new Response(null, { status: 403 });
    const ids = path.includes("/compat/") ? ["other/chat", "google-ai-studio/gemini-decision-1", "google-ai-studio/gemini-flash"] : ["test/shared", "bad\nname"];
    return Response.json({ data: ids.map(id => ({ id })) });
  });
  assert.equal(calls.length, 5);
  assert.equal(results.find(r => r.source === "Morph")?.models, undefined);
  const all = results.flatMap(r => r.models ?? []);
  assert.equal(all.length, 4);
  assert.equal(new Set(all.map(row => row.id)).size, 4);
  assert.equal(all.filter(row => row.wire === "test/shared").length, 3);
  assert.equal(all.find(row => row.source === "Gemini")?.wire, "google-ai-studio/gemini-flash");
});
