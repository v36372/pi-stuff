export function parseOrigin(config: string): string {
  try {
    const { origin } = JSON.parse(config);
    const url = new URL(origin);
    if (url.protocol === "https:" && url.origin === origin) return origin;
  } catch { /* Don't echo malformed config. */ }
  throw new Error("Set origin in cloudflare-access.json to an HTTPS origin without a trailing slash");
}

// Cloudflare checks the signature. Pi only needs the expiry for its cache.
export function tokenExpiry(token: string): number {
  try {
    if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
      const { exp } = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
      if (Number.isSafeInteger(exp) && exp * 1000 > Date.now()) return exp * 1000;
    }
  } catch { /* Never include token data in diagnostics. */ }
  throw new Error("Invalid or expired Access session");
}

export function accessRequest(request: Request, origin: string, path: string, access: string) {
  if (request.url !== origin + path + "/chat/completions" || request.method !== "POST") {
    throw new Error("Unexpected gateway request");
  }
  request.headers.delete("Authorization");
  request.headers.set("cf-access-token", access);
  request.headers.set("cf-aig-byok-alias", path === "/compat" ? "chat" : "default");
  return request;
}
