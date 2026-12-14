import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOrigin, tokenExpiry, accessRequest } from "./gateway.ts";

const origin = "https://gateway.example.org";
test("requires an HTTPS origin without userinfo, path or parameters", () => {
  assert.equal(parseOrigin(JSON.stringify({ origin })), origin);
  for (const url of ["http://example.org", "https://u:p@example.org", origin + "/v1", origin + "?x"]) {
    assert.throws(() => parseOrigin(JSON.stringify({ origin: url })));
  }
});

test("expiry is in milliseconds and malformed or stale tokens are rejected", () => {
  const token = (exp: number) => "mock." + Buffer.from(JSON.stringify({ exp })).toString("base64url") + ".mock";
  const future = Math.floor(Date.now() / 1000) + 3600;
  assert.equal(tokenExpiry(token(future)), future * 1000);
  for (const value of [token(0), "bad", "a.b.c"]) assert.throws(() => tokenExpiry(value), /Invalid or expired/);
});

test("Access replaces bearer credentials and Gemini chat uses a separate alias", () => {
  for (const path of ["/openrouter/v1", "/custom-iac-hermes/v1", "/compat"]) {
    const req = new Request(origin + path + "/chat/completions", { method: "POST", headers: { Authorization: "Bearer dummy" } });
    const { headers } = accessRequest(req, origin, path, "session");
    assert.equal(headers.has("authorization"), false);
    assert.equal(headers.get("cf-access-token"), "session");
    assert.equal(headers.get("cf-aig-byok-alias"), path === "/compat" ? "chat" : "default");
  }
});

test("never attaches the token to an unexpected destination", () => {
  const request = new Request("https://other.example.org/compat/chat/completions", { method: "POST" });
  assert.throws(() => accessRequest(request, origin, "/compat", "session"));
  assert.equal(request.headers.has("cf-access-token"), false);
});
