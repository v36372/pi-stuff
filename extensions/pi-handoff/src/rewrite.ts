import { parseMarkedPrompt } from "../better.ts";
import type { TreeStrategy } from "./tree-config.ts";

const SYSTEM = `You rewrite a user's prompt to a coding agent. You do not answer the prompt and you do not start the work.

Rules:
- Keep the user's actual goal, scope, and voice. Do not add work they did not ask for.
- Make the request clearer: explicit goal, relevant context they already gave, constraints, and success criteria.
- Do not invent file names, APIs, or stack details they did not mention.
- If the original is already clear and complete, return it unchanged.
- Return only the rewritten prompt inside the tags below, with nothing after the closing tag.

<improved-prompt>
the rewritten prompt
</improved-prompt>`;

export interface Completer {
  complete(prompt: string, signal?: AbortSignal): Promise<string>;
}

export interface RewriteInput {
  readonly original: string;
  readonly strategy: TreeStrategy;
  readonly path: readonly string[];
}

export function buildRewritePrompt(input: RewriteInput): string {
  return [
    SYSTEM,
    `## Intent`,
    `${input.strategy.name} (${input.path.join(" → ") || "unknown"})`,
    input.strategy.instructions,
    `## Original prompt`,
    input.original,
  ].join("\n\n");
}

export async function rewritePrompt(input: RewriteInput, completer: Completer, signal?: AbortSignal): Promise<string> {
  const reply = await completer.complete(buildRewritePrompt(input), signal);
  try {
    return parseMarkedPrompt(reply);
  } catch {
    const trimmed = reply.trim();
    if (!trimmed) throw new Error("The rewriter returned an empty prompt");
    return trimmed;
  }
}
