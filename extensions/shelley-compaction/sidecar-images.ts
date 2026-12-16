import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConversationMessage } from "./core.ts";

const imageExtensions = new Map([
  ["image/jpeg", "jpg"], ["image/png", "png"], ["image/gif", "gif"],
  ["image/webp", "webp"], ["image/bmp", "bmp"],
]);

/** Read legacy image-store v1 sidecars without loading the removed extension or following links in chat text. */
export async function restoreSidecarImages(message: ConversationMessage, details: unknown, agentDir: string): Promise<ConversationMessage> {
  if (message.role === "assistant" || !details || typeof details !== "object" || !("__pi_image_store" in details)) return message;
  const store = details.__pi_image_store;
  if (!store || typeof store !== "object" || !("version" in store) || store.version !== 1 || !("refs" in store) || !Array.isArray(store.refs)) return message;
  const content = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : [...message.content];
  // A trimmed output still has the original details, but no longer has the placeholder.
  if (message.role === "toolResult" && !content.some(c => c.type === "text" && c.text === "[image stored externally]")) return message;
  for (const ref of store.refs) {
    if (typeof ref?.digest !== "string" || !/^[0-9a-f]{64}$/.test(ref.digest) || typeof ref.mimeType !== "string") continue;
    const suffix = imageExtensions.get(ref.mimeType.toLowerCase()) ?? "img";
    const path = join(agentDir, "image-store", "sha256", ref.digest.slice(0, 2), `${ref.digest}.${suffix}`);
    const data = await readFile(path).catch(() => undefined);
    if (data && data.length === ref.bytes && createHash("sha256").update(data).digest("hex") === ref.digest) {
      content.push({ type: "image", data: data.toString("base64"), mimeType: ref.mimeType });
    } else {
      content.push({ type: "text", text: `[Image ${ref.digest.slice(0, 8)} sidecar unavailable]` });
    }
  }
  return { ...message, content };
}
