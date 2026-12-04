const TRIVIAL = /^(ok|okay|k|yes|y|yeah|yep|no|n|nope|thanks|thank you|thx|ty|sure|please|go(?:\s+ahead)?|continue|proceed|lgtm|ship\s*it|do it|go on|wait|stop|cancel|nevermind|never mind)[.!?]*$/i;

const FILLER = /^(um+|uh+|hm+|hmm+|ah+|huh)[.!?]*$/i;

/** Prompts that should never spend a classifier or rewriter call. */
export function heuristicSkip(text: string, options: { bypassPrefix: string; skipTrivial: boolean }): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return "empty";
  if (options.bypassPrefix && trimmed.startsWith(options.bypassPrefix)) return "bypass prefix";
  if (trimmed.startsWith("/")) return "slash command";
  if (!options.skipTrivial) return undefined;
  if (TRIVIAL.test(trimmed) || FILLER.test(trimmed)) return "acknowledgement";
  if (trimmed.length <= 2) return "too short";
  if (trimmed.length < 12 && !/\s/.test(trimmed)) return "single short token";
  return undefined;
}

export function stripBypassPrefix(text: string, prefix: string): string {
  const trimmed = text.trimStart();
  if (prefix && trimmed.startsWith(prefix)) return trimmed.slice(prefix.length).trimStart();
  return text;
}

export function alreadyGood(original: string, improved: string): boolean {
  const a = original.trim().replace(/\s+/g, " ");
  const b = improved.trim().replace(/\s+/g, " ");
  if (!b || a === b) return true;
  if (b.length < a.length * 0.8) return true;
  return false;
}
