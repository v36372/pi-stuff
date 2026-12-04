import type { Answer, Decider, DecisionRequest, DecisionResult } from "@osolmaz/switch";

const KEYWORDS: Record<string, readonly string[]> = {
  skip: ["ok", "thanks", "thank you", "yes", "yep", "lgtm", "continue", "go ahead", "sure"],
  debug: ["bug", "error", "fail", "crash", "broken", "exception", "stack trace", "not working", "fix"],
  test: ["test", "spec", "coverage", "assert", "vitest", "jest"],
  refactor: ["refactor", "rename", "extract", "cleanup", "clean up", "restructure", "move"],
  implement: ["add", "implement", "create", "write", "build", "feature", "make"],
  explain: ["how does", "why does", "explain", "what is", "walk me through", "understand"],
  lookup: ["where is", "find", "which file", "search for", "look up"],
  design: ["design", "architect", "approach", "tradeoff", "should we"],
  plan: ["plan", "steps", "roadmap", "break down", "how should i"],
  review_code: ["review", "pr", "diff", "look at this", "critique"],
  docs: ["readme", "docs", "document", "comment"],
  coding: ["code", "function", "class", "component", "api", "type", "fix", "bug", "crash", "add", "implement", "refactor", "test"],
  question: ["?", "how", "what", "why", "where", "which"],
  planning: ["plan", "design", "approach"],
  review: ["review", "docs", "readme"],
};

export function scoreLabel(prompt: string, label: string): number {
  const hay = prompt.toLowerCase();
  const needles = KEYWORDS[label] ?? [label.replaceAll("_", " ")];
  let score = 0;
  for (const needle of needles) {
    if (hay.includes(needle)) score += needle.length;
  }
  if (label === "skip" && prompt.trim().length < 24) score += 8;
  if (label === "question" && hay.includes("?")) score += 6;
  return score;
}

/** Offline decider used in tests and when no classifier or chat model is available. */
export function heuristicDecider(model = "heuristic/keywords"): Decider {
  return {
    model,
    window: 32_000,
    charsPerToken: 3,
    decide(request: DecisionRequest): Promise<DecisionResult> {
      const prompt = String(request.decisionState["user_prompt"] ?? "");
      const answers: Record<string, Answer> = {};
      for (const [id, question] of Object.entries(request.decisionQuestions)) {
        if (question.type !== "choice") continue;
        const labels = Object.keys(question.criteria);
        let best = labels.find((label) => label !== "skip") ?? labels[0] ?? "skip";
        let bestScore = 0;
        for (const label of labels) {
          const score = scoreLabel(prompt, label);
          if (score > bestScore) {
            best = label;
            bestScore = score;
          }
        }
        const confidence = bestScore <= 0 ? 0.35 : Math.min(0.9, 0.5 + bestScore / 40);
        answers[id] = {
          type: "choice",
          choice: best,
          probabilities: { [best]: confidence },
          confidence,
        };
      }
      return Promise.resolve({
        decisionAnswers: answers,
        api: "heuristic",
        provider: "heuristic",
        model,
        stopReason: "stop",
        timestamp: Date.now(),
        tooLong: false,
        milliseconds: 0,
      });
    },
  };
}
